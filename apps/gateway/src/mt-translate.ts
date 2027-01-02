import { getAiProviderBaseUrl } from "@billing/contracts";
import {
  executeOperation,
  requestFingerprint,
  UpstreamFailure,
} from "./execution.js";
import { mapProviderHttpError } from "./billing-errors.js";
import { BadRequestException, ForbiddenException } from "@nestjs/common";
import type {
  ByokMode,
  TranslateRequest,
  TranslateResponse,
} from "@billing/contracts";
import type { GatewayAuthContext } from "./auth.js";
import type { GatewayService } from "./gateway.service.js";

const MAX_TRANSLATE_TOTAL_CHARS = 200_000;
const TRANSLATE_TIMEOUT_MS = 30_000;
const DEEPL_MODEL_TYPES = new Set([
  "latency_optimized",
  "quality_optimized",
  "prefer_quality_optimized",
]);
const GOOGLE_TRANSLATE_MODELS = new Set(["nmt", "base"]);
const GOOGLE_QUOTA_PATTERN =
  /\bquota\b|character limit|limit exceeded|resource[_ ]exhausted|\bbilling\b/i;

function trimTrailingSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

/** Counts Unicode code points (matching provider billing rather than UTF-16 code units). */
export function countTranslationCharacters(texts: readonly string[]): number {
  let total = 0;
  for (const text of texts) {
    total += [...text].length;
  }
  return total;
}

/** DeepL v2 accepts only base language codes in `source_lang` (e.g. `EN`, `PT`, `ZH`). */
export function normalizeDeepLSourceLanguage(language: string): string {
  const base = language.trim().split(/[-_]/)[0] ?? language.trim();
  return base.toUpperCase();
}

export function resolveDeepLTranslateUrl(
  apiKey: string,
  baseUrl?: string,
): string {
  const custom = baseUrl?.trim();
  if (custom) {
    const trimmed = trimTrailingSlash(custom);
    return trimmed.endsWith("/v2/translate")
      ? trimmed
      : `${trimmed}/v2/translate`;
  }
  return `${getAiProviderBaseUrl("deepl", apiKey)}/v2/translate`;
}

export function resolveGoogleTranslateUrl(baseUrl?: string): string {
  const custom = baseUrl?.trim();
  if (custom) {
    const trimmed = trimTrailingSlash(custom);
    return trimmed.endsWith("/language/translate/v2")
      ? trimmed
      : `${trimmed}/language/translate/v2`;
  }
  return `${getAiProviderBaseUrl("google_translate")}/language/translate/v2`;
}

/** Google Cloud Translation v2 HTML-escapes its output even in `text` mode. */
export function decodeGoogleHtmlEntities(value: string): string {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&#39;", "'")
    .replaceAll("&#x27;", "'")
    .replaceAll("&#X27;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replace(/&#(\d+);/g, (_match, dec: string) => {
      const codePoint = Number.parseInt(dec, 10);
      return Number.isInteger(codePoint) &&
        codePoint >= 0 &&
        codePoint <= 0x10ffff
        ? String.fromCodePoint(codePoint)
        : _match;
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_match, hex: string) => {
      const codePoint = Number.parseInt(hex, 16);
      return Number.isInteger(codePoint) &&
        codePoint >= 0 &&
        codePoint <= 0x10ffff
        ? String.fromCodePoint(codePoint)
        : _match;
    })
    .replaceAll("&amp;", "&");
}

function parseJson(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

interface ParsedProviderTranslation {
  translations: string[];
  detectedSourceLanguage?: string;
  billedChars: number;
}

function parseDeepLResponse(
  payload: Record<string, unknown> | null,
  sourceTexts: readonly string[],
  fallbackChars: number,
): ParsedProviderTranslation | null {
  const list = payload?.translations;
  if (!Array.isArray(list) || list.length !== sourceTexts.length) {
    return null;
  }
  const translations: string[] = [];
  let hasAllBilled = list.length > 0;
  let billedSum = 0;
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return null;
    }
    const record = item as Record<string, unknown>;
    if (typeof record.text !== "string") {
      return null;
    }
    if (sourceTexts[i]!.trim() !== "" && record.text.trim() === "") {
      return null;
    }
    translations.push(record.text);
    const billed = record.billed_characters;
    if (typeof billed === "number" && Number.isInteger(billed) && billed >= 0) {
      billedSum += billed;
    } else {
      hasAllBilled = false;
    }
  }
  const first = list[0] as Record<string, unknown> | undefined;
  const detectedSourceLanguage =
    typeof first?.detected_source_language === "string" &&
    first.detected_source_language.trim() !== ""
      ? first.detected_source_language.trim().toLowerCase()
      : undefined;
  return {
    translations,
    ...(detectedSourceLanguage ? { detectedSourceLanguage } : {}),
    billedChars: hasAllBilled ? billedSum : fallbackChars,
  };
}

function parseGoogleResponse(
  payload: Record<string, unknown> | null,
  sourceTexts: readonly string[],
  format: "text" | "html",
  fallbackChars: number,
): ParsedProviderTranslation | null {
  const data = payload?.data;
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return null;
  }
  const list = (data as Record<string, unknown>).translations;
  if (!Array.isArray(list) || list.length !== sourceTexts.length) {
    return null;
  }
  const translations: string[] = [];
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return null;
    }
    const record = item as Record<string, unknown>;
    if (typeof record.translatedText !== "string") {
      return null;
    }
    const text =
      format === "text"
        ? decodeGoogleHtmlEntities(record.translatedText)
        : record.translatedText;
    if (sourceTexts[i]!.trim() !== "" && text.trim() === "") {
      return null;
    }
    translations.push(text);
  }
  const first = list[0] as Record<string, unknown> | undefined;
  const detectedSourceLanguage =
    typeof first?.detectedSourceLanguage === "string" &&
    first.detectedSourceLanguage.trim() !== ""
      ? first.detectedSourceLanguage.trim()
      : undefined;
  return {
    translations,
    ...(detectedSourceLanguage ? { detectedSourceLanguage } : {}),
    billedChars: fallbackChars,
  };
}

interface TranslationProvider {
  request(
    body: TranslateRequest,
    model: string,
    apiKey: string,
    baseUrl?: string,
  ): {
    url: string;
    headers: Record<string, string>;
    body: Record<string, unknown>;
  };
  parse(
    raw: string,
    request: TranslateRequest,
    inputChars: number,
  ): ParsedProviderTranslation | null;
}

function translationSource(request: TranslateRequest) {
  const source = request.sourceLanguage?.trim();
  return source && source.toLowerCase() !== "auto" ? source : undefined;
}

const TRANSLATION_PROVIDERS = new Map<string, TranslationProvider>([
  [
    "deepl",
    {
      request(request, model, apiKey, baseUrl) {
        const source = translationSource(request);
        return {
          url: resolveDeepLTranslateUrl(apiKey, baseUrl),
          headers: { Authorization: `DeepL-Auth-Key ${apiKey}` },
          body: {
            text: request.texts,
            target_lang: request.targetLanguage.toUpperCase(),
            ...(source
              ? { source_lang: normalizeDeepLSourceLanguage(source) }
              : {}),
            ...(request.format === "html" ? { tag_handling: "html" } : {}),
            ...(DEEPL_MODEL_TYPES.has(model) ? { model_type: model } : {}),
            show_billed_characters: true,
          },
        };
      },
      parse: (raw, request, chars) =>
        parseDeepLResponse(parseJson(raw), request.texts, chars),
    },
  ],
  [
    "google_translate",
    {
      request(request, model, apiKey, baseUrl) {
        const source = translationSource(request);
        return {
          url: resolveGoogleTranslateUrl(baseUrl),
          headers: { "x-goog-api-key": apiKey },
          body: {
            q: request.texts,
            target: request.targetLanguage,
            ...(source ? { source } : {}),
            format: request.format,
            ...(GOOGLE_TRANSLATE_MODELS.has(model) ? { model } : {}),
          },
        };
      },
      parse: (raw, request, chars) =>
        parseGoogleResponse(
          parseJson(raw),
          request.texts,
          request.format,
          chars,
        ),
    },
  ],
]);

export async function handleTranslateHttp(
  service: GatewayService,
  options: {
    authContext: GatewayAuthContext;
    idempotencyKey: string;
    body: TranslateRequest;
    accountId?: string;
    featureId?: string;
    byokMode?: ByokMode;
    byokApiKey?: string;
    allowPurchasedCredits?: boolean;
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
  },
): Promise<TranslateResponse> {
  const { authContext, body } = options;
  const inputChars = countTranslationCharacters(body.texts);
  if (inputChars > MAX_TRANSLATE_TOTAL_CHARS) {
    throw new BadRequestException({ code: "INVALID_REQUEST" });
  }

  const {
    accountId,
    featureId,
    model: targetModel,
  } = await service.resolveMtTarget(
    authContext,
    body.model,
    options.accountId,
    options.featureId,
  );
  const execCtx = await service.resolveExecutionContext(
    authContext,
    accountId,
    targetModel.provider,
    options.byokMode,
    options.byokApiKey,
  );
  const isByok = execCtx.mode === "byok";

  if (inputChars === 0) {
    if (isByok) {
      await service.billing
        .authorizeByok(authContext.productId, {
          accountId,
          featureId,
          modelId: targetModel.id,
          ...(authContext.actorId ? { actorId: authContext.actorId } : {}),
        })
        .catch((error) => service.rethrowBilling(error));
    } else {
      const { entitlements } = await service.billing
        .entitlements(authContext.productId, accountId)
        .catch((error) => service.rethrowBilling(error));
      if (entitlements["ai.enabled"] !== true) {
        throw new ForbiddenException({ code: "ENTITLEMENT_DENIED" });
      }
    }
    return {
      translations: body.texts.map(() => ""),
      provider: targetModel.provider,
      model: targetModel.model,
      usage: { characters: 0 },
    };
  }

  return executeOperation(
    service,
    options,
    {
      accountId,
      featureId,
      modelId: targetModel.id,
      provider: targetModel.provider,
    },
    requestFingerprint({
      productId: authContext.productId,
      accountId,
      featureId,
      modelId: targetModel.id,
      texts: body.texts,
      targetLanguage: body.targetLanguage,
      sourceLanguage: body.sourceLanguage ?? null,
      format: body.format,
    }),
    {
      estimateHold: () => ({ meters: { characters: String(inputChars) } }),
      async execute({ signal }) {
        const provider = TRANSLATION_PROVIDERS.get(targetModel.provider);
        if (!provider)
          throw new UpstreamFailure({
            status: 400,
            code: "UNSUPPORTED_PROVIDER",
          });
        const request = provider.request(
          body,
          targetModel.model,
          execCtx.keys[targetModel.provider] ?? "",
          execCtx.configs[targetModel.provider]?.baseUrl,
        );
        const fetchFn = options.fetchImpl ?? fetch;

        let response: Response;
        try {
          response = await fetchFn(request.url, {
            method: "POST",
            headers: { ...request.headers, "Content-Type": "application/json" },
            body: JSON.stringify(request.body),
            signal: signal
              ? AbortSignal.any([
                  signal,
                  AbortSignal.timeout(TRANSLATE_TIMEOUT_MS),
                ])
              : AbortSignal.timeout(TRANSLATE_TIMEOUT_MS),
          });
        } catch {
          throw new UpstreamFailure(
            { status: 503, code: "PROVIDER_FAILED" },
            true,
          );
        }
        const rawText = await response.text().catch(() => "");
        if (!response.ok) {
          throw new UpstreamFailure(
            mapProviderHttpError(isByok, response.status, {
              invalidRequest: true,
              quotaExceeded:
                response.status === 456 ||
                (response.status === 403 && GOOGLE_QUOTA_PATTERN.test(rawText)),
            }),
          );
        }

        const parsed = provider.parse(rawText, body, inputChars);
        if (!parsed)
          throw new UpstreamFailure({ status: 503, code: "PROVIDER_FAILED" });

        const result: TranslateResponse = {
          translations: parsed.translations,
          ...(parsed.detectedSourceLanguage
            ? { detectedSourceLanguage: parsed.detectedSourceLanguage }
            : {}),
          provider: targetModel.provider,
          model: targetModel.model,
          usage: { characters: parsed.billedChars },
        };
        const meters = { characters: String(parsed.billedChars) };
        const rawUsage = {
          inputCharacters: inputChars,
          billedCharacters: parsed.billedChars,
          textCount: body.texts.length,
        };

        return { response: result, usage: { meters, rawUsage, status: "ok" } };
      },
    },
    execCtx,
  );
}
