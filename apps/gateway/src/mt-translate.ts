import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Logger,
  ServiceUnavailableException,
} from "@nestjs/common";
import { createHash } from "node:crypto";
import type {
  ByokMode,
  TranslateRequest,
  TranslateResponse,
} from "@billing/contracts";
import type { GatewayAuthContext } from "./auth.js";
import type { GatewayService } from "./gateway.service.js";

const logger = new Logger("MtTranslate");
const MAX_TRANSLATE_TOTAL_CHARS = 200_000;
const TRANSLATE_TIMEOUT_MS = 30_000;
const DEEPL_DEFAULT_PRO_ENDPOINT = "https://api.deepl.com/v2/translate";
const DEEPL_DEFAULT_FREE_ENDPOINT = "https://api-free.deepl.com/v2/translate";
const GOOGLE_DEFAULT_TRANSLATE_ENDPOINT =
  "https://translation.googleapis.com/language/translate/v2";

const DEEPL_MODEL_TYPES = new Set([
  "latency_optimized",
  "quality_optimized",
  "prefer_quality_optimized",
]);
const GOOGLE_TRANSLATE_MODELS = new Set(["nmt", "base"]);
const GOOGLE_QUOTA_PATTERN =
  /\bquota\b|character limit|limit exceeded|resource[_ ]exhausted|\bbilling\b/i;

function hashValue(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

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
  return apiKey.trim().endsWith(":fx")
    ? DEEPL_DEFAULT_FREE_ENDPOINT
    : DEEPL_DEFAULT_PRO_ENDPOINT;
}

export function resolveGoogleTranslateUrl(baseUrl?: string): string {
  const custom = baseUrl?.trim();
  if (custom) {
    const trimmed = trimTrailingSlash(custom);
    return trimmed.endsWith("/language/translate/v2")
      ? trimmed
      : `${trimmed}/language/translate/v2`;
  }
  return GOOGLE_DEFAULT_TRANSLATE_ENDPOINT;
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

function mapProviderHttpError(
  isByok: boolean,
  status: number,
  bodyText: string,
): { status: number; code: string } {
  if (isByok) {
    if (
      status === 456 ||
      status === 429 ||
      (status === 403 && GOOGLE_QUOTA_PATTERN.test(bodyText))
    ) {
      return { status: 429, code: "BYOK_PROVIDER_QUOTA_EXCEEDED" };
    }
    if (status === 401 || status === 403) {
      return { status: 401, code: "BYOK_PROVIDER_AUTH_FAILED" };
    }
    if (status === 400) {
      return { status: 400, code: "INVALID_REQUEST" };
    }
    return { status: 503, code: "PROVIDER_FAILED" };
  }
  if (status === 400) {
    return { status: 400, code: "INVALID_REQUEST" };
  }
  if (status === 429) {
    return { status: 429, code: "PROVIDER_RATE_LIMITED" };
  }
  return { status: 503, code: "PROVIDER_FAILED" };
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

function throwCachedError(errorValue: unknown): never {
  if (errorValue && typeof errorValue === "object" && "code" in errorValue) {
    const err = errorValue as { status?: unknown; code?: unknown };
    const status =
      typeof err.status === "number" && err.status >= 400 && err.status < 600
        ? err.status
        : 503;
    const code = typeof err.code === "string" ? err.code : "PROVIDER_FAILED";
    throw new HttpException({ code }, status);
  }
  throw new ServiceUnavailableException({ code: "PROVIDER_FAILED" });
}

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
    fetchImpl?: typeof fetch;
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
  const key = options.idempotencyKey;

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

  let hold: { id: string } | undefined;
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
    const fingerprint = hashValue(
      JSON.stringify({
        productId: authContext.productId,
        accountId,
        featureId,
        modelId: targetModel.id,
        texts: body.texts,
        targetLanguage: body.targetLanguage,
        sourceLanguage: body.sourceLanguage ?? null,
        format: body.format,
      }),
    );
    const existing = await service.outbox.findExisting(key);
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        throw new ConflictException({ code: "IDEMPOTENCY_CONFLICT" });
      }
      if (existing.response) {
        if (
          typeof existing.response === "object" &&
          "error" in existing.response &&
          existing.response.error
        ) {
          throwCachedError(existing.response.error);
        }
        return existing.response as unknown as TranslateResponse;
      }
      throw new ConflictException({ code: "REQUEST_IN_PROGRESS" });
    }
    const reserved = await service.billing
      .reserveMetered(
        authContext.productId,
        {
          accountId,
          featureId,
          modelId: targetModel.id,
          ...(authContext.actorId ? { actorId: authContext.actorId } : {}),
          meters: { characters: String(inputChars) },
        },
        key,
      )
      .catch((error) => service.rethrowBilling(error));
    hold = reserved.hold;
    const prior = await service.outbox.begin(
      key,
      fingerprint,
      hold.id,
      authContext.productId,
    );
    if (!prior.created) {
      if (prior.response) {
        if (
          typeof prior.response === "object" &&
          "error" in prior.response &&
          prior.response.error
        ) {
          throwCachedError(prior.response.error);
        }
        return prior.response as unknown as TranslateResponse;
      }
      throw new ConflictException({ code: "REQUEST_IN_PROGRESS" });
    }
  }

  const recordError = async (mapped: { status: number; code: string }) => {
    if (isByok) {
      await service.recordByokUsageDurable(authContext, key, {
        accountId,
        featureId,
        modelId: targetModel.id,
        meters: {},
        status: "error",
      });
    } else if (hold) {
      await service.outbox.enqueue(
        key,
        {
          holdId: hold.id,
          action: "commit",
          usage: { meters: {}, status: "error" },
        },
        { error: mapped },
      );
      void service.outbox.flush().catch(() => undefined);
    }
  };

  const apiKey = execCtx.keys[targetModel.provider] ?? "";
  const fetchFn = options.fetchImpl ?? fetch;
  const sourceLang = body.sourceLanguage?.trim();
  const hasSourceLang =
    Boolean(sourceLang) && sourceLang!.toLowerCase() !== "auto";

  let url: string;
  let headers: Record<string, string>;
  let requestBody: Record<string, unknown>;

  if (targetModel.provider === "deepl") {
    url = resolveDeepLTranslateUrl(apiKey, execCtx.configs.deepl?.baseUrl);
    headers = {
      Authorization: `DeepL-Auth-Key ${apiKey}`,
      "Content-Type": "application/json",
    };
    requestBody = {
      text: body.texts,
      target_lang: body.targetLanguage.toUpperCase(),
      ...(hasSourceLang
        ? { source_lang: normalizeDeepLSourceLanguage(sourceLang!) }
        : {}),
      ...(body.format === "html" ? { tag_handling: "html" } : {}),
      ...(DEEPL_MODEL_TYPES.has(targetModel.model)
        ? { model_type: targetModel.model }
        : {}),
      show_billed_characters: true,
    };
  } else if (targetModel.provider === "google_translate") {
    url = resolveGoogleTranslateUrl(execCtx.configs.google_translate?.baseUrl);
    headers = {
      "x-goog-api-key": apiKey,
      "Content-Type": "application/json",
    };
    requestBody = {
      q: body.texts,
      target: body.targetLanguage,
      ...(hasSourceLang ? { source: sourceLang! } : {}),
      format: body.format,
      ...(GOOGLE_TRANSLATE_MODELS.has(targetModel.model)
        ? { model: targetModel.model }
        : {}),
    };
  } else {
    const mapped = { status: 400, code: "UNSUPPORTED_PROVIDER" };
    await recordError(mapped);
    throw new HttpException({ code: mapped.code }, mapped.status);
  }

  let response: Response;
  try {
    response = await fetchFn(url, {
      method: "POST",
      headers,
      body: JSON.stringify(requestBody),
      signal: AbortSignal.timeout(TRANSLATE_TIMEOUT_MS),
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    logger.warn(
      `MT upstream request failed (provider=${targetModel.provider}, model=${targetModel.model}, byok=${isByok}): ${reason}`,
    );
    const mapped = { status: 503, code: "PROVIDER_FAILED" };
    if (isByok) {
      await recordError(mapped);
    } else if (hold) {
      await service.billing
        .reportDiscrepancy(
          authContext.productId,
          hold.id,
          "provider_outcome_unknown",
        )
        .catch(() => undefined);
    }
    throw new HttpException({ code: mapped.code }, mapped.status);
  }

  const rawText = await response.text().catch(() => "");
  if (!response.ok) {
    const snippet = rawText.replace(/\s+/g, " ").trim().slice(0, 300);
    logger.warn(
      `MT upstream returned HTTP ${response.status} (provider=${targetModel.provider}, model=${targetModel.model}, byok=${isByok}): ${snippet}`,
    );
    const mapped = mapProviderHttpError(isByok, response.status, rawText);
    await recordError(mapped);
    throw new HttpException({ code: mapped.code }, mapped.status);
  }

  const payload = parseJson(rawText);
  const parsed =
    targetModel.provider === "deepl"
      ? parseDeepLResponse(payload, body.texts, inputChars)
      : parseGoogleResponse(payload, body.texts, body.format, inputChars);
  if (!parsed) {
    logger.warn(
      `MT upstream returned invalid or empty payload (provider=${targetModel.provider}, model=${targetModel.model}, byok=${isByok})`,
    );
    const mapped = { status: 503, code: "PROVIDER_FAILED" };
    await recordError(mapped);
    throw new HttpException({ code: mapped.code }, mapped.status);
  }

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

  if (isByok) {
    await service.recordByokUsageDurable(authContext, key, {
      accountId,
      featureId,
      modelId: targetModel.id,
      meters,
      rawUsage,
      status: "ok",
    });
  } else if (hold) {
    await service.outbox.enqueue(
      key,
      {
        holdId: hold.id,
        action: "commit",
        usage: { meters, rawUsage, status: "ok" },
      },
      result as unknown as Record<string, unknown>,
    );
    void service.outbox.flush().catch(() => undefined);
  }

  return result;
}
