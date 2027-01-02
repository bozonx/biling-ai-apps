import { AI_PROVIDER_REGISTRY, getAiProviderSpec } from "@billing/contracts";
import {
  executeOperation,
  requestFingerprint,
  UpstreamFailure,
} from "./execution.js";
import { mapProviderHttpError } from "./billing-errors.js";
import { BadRequestException } from "@nestjs/common";
import type {
  ByokMode,
  WebFetchRequest,
  WebFetchResponse,
  WebSearchRequest,
  WebSearchResponse,
  WebSearchResultItem,
} from "@billing/contracts";
import type { GatewayAuthContext } from "./auth.js";
import type { GatewayService } from "./gateway.service.js";

const WEB_TIMEOUT_MS = 30_000;
const MAX_WEB_RESPONSE_BYTES = 10 * 1024 * 1024;
const DEFAULT_SEARCH_COUNT = 5;
const MAX_SEARCH_COUNT = 20;
const MAX_SEARCH_SNIPPET_LEN = 1000;

function trimTrailingSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

function isControlChar(code: number): boolean {
  return code < 0x20 || code === 0x7f;
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    if (isControlChar(value.charCodeAt(i))) return true;
  }
  return false;
}

export function normalizeSiteFilter(raw?: string): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw
    .trim()
    .replace(/^site:/i, "")
    .trim();
  if (!trimmed) return undefined;
  if (/\s/.test(trimmed) || hasControlChars(trimmed)) {
    throw new BadRequestException({ code: "INVALID_REQUEST" });
  }
  return trimmed;
}

export function normalizeLocaleHeader(raw?: string): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > 35 || /\s/.test(trimmed) || hasControlChars(trimmed)) {
    throw new BadRequestException({ code: "INVALID_REQUEST" });
  }
  return trimmed;
}

function truncateSnippet(value: string): string {
  const chars = [...value];
  if (chars.length <= MAX_SEARCH_SNIPPET_LEN) return value;
  return `${chars.slice(0, MAX_SEARCH_SNIPPET_LEN).join("")}...`;
}

function estimateTokensFromText(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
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

function readPositiveInt(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) {
    return value;
  }
  return undefined;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

class ResponseTooLargeError extends Error {
  constructor() {
    super("Upstream web response exceeded size limit");
    this.name = "ResponseTooLargeError";
  }
}

async function readBoundedText(
  response: Response,
  maxBytes = MAX_WEB_RESPONSE_BYTES,
): Promise<string> {
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new ResponseTooLargeError();
    }
    return text;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new ResponseTooLargeError();
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  const merged = Buffer.concat(chunks, total);
  return merged.toString("utf8");
}

function buildAbortSignal(clientSignal?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(WEB_TIMEOUT_MS);
  if (!clientSignal) return timeoutSignal;
  return AbortSignal.any([timeoutSignal, clientSignal]);
}

interface UpstreamRequestSpec {
  url: string;
  method: "GET" | "POST";
  headers: Record<string, string>;
  body?: string;
}

interface ParsedSearchResult {
  results: WebSearchResultItem[];
  meters: Record<string, string>;
  usage: { tokens?: number; requests?: number };
  rawUsage: Record<string, unknown>;
}

interface ParsedFetchResult {
  url: string;
  title?: string;
  content: string;
  meters: Record<string, string>;
  usage: { tokens?: number; requests?: number };
  rawUsage: Record<string, unknown>;
}

interface WebProviderAdapter {
  buildSearchRequest(
    req: WebSearchRequest,
    apiKey: string,
    baseUrl?: string,
  ): UpstreamRequestSpec;
  parseSearchResponse(
    rawText: string,
    count: number,
  ): ParsedSearchResult | null;
  buildFetchRequest?(
    req: WebFetchRequest,
    apiKey: string,
    baseUrl?: string,
  ): UpstreamRequestSpec;
  parseFetchResponse?(
    rawText: string,
    requestedUrl: string,
  ): ParsedFetchResult | null;
}

function queryWithSite(query: string, site?: string): string {
  return site ? `site:${site} ${query}` : query;
}

const jinaAdapter: WebProviderAdapter = {
  buildSearchRequest(req, apiKey, baseUrl) {
    const custom = baseUrl?.trim();
    const url = custom
      ? `${trimTrailingSlash(custom)}/`
      : AI_PROVIDER_REGISTRY.jina!.baseUrl! +
        AI_PROVIDER_REGISTRY.jina!.endpoints!.search!;
    const site = normalizeSiteFilter(req.site);
    const num = Math.min(
      Math.max(req.count ?? DEFAULT_SEARCH_COUNT, 1),
      MAX_SEARCH_COUNT,
    );
    const headers: Record<string, string> = {
      Accept: "application/json",
      "Content-Type": "application/json",
      "X-Respond-With": "no-content",
    };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    if (site) headers["X-Site"] = site;
    const body = JSON.stringify({
      q: req.query.trim(),
      num,
      ...(req.country ? { gl: req.country.toLowerCase() } : {}),
      ...(req.language ? { hl: req.language } : {}),
      ...(req.location ? { location: req.location } : {}),
      ...(req.page ? { page: req.page } : {}),
    });
    return { url, method: "POST", headers, body };
  },
  parseSearchResponse(rawText, count) {
    const envelope = parseJson(rawText);
    if (!envelope || !Array.isArray(envelope.data)) return null;
    const results: WebSearchResultItem[] = envelope.data
      .slice(0, count)
      .map((item) => {
        const rec = asRecord(item);
        return {
          title: typeof rec?.title === "string" ? rec.title : "",
          url: typeof rec?.url === "string" ? rec.url : "",
          description: truncateSnippet(
            typeof rec?.description === "string" ? rec.description : "",
          ),
        };
      });
    const metaUsage = asRecord(asRecord(envelope.meta)?.usage);
    const rootUsage = asRecord(envelope.usage);
    const reportedTokens =
      readPositiveInt(metaUsage?.tokens) ?? readPositiveInt(rootUsage?.tokens);
    const tokens = reportedTokens ?? estimateTokensFromText(rawText);
    return {
      results,
      meters: { tokens: String(tokens) },
      usage: { tokens },
      rawUsage: {
        reportedTokens: reportedTokens ?? null,
        estimated: reportedTokens === undefined,
        resultCount: results.length,
      },
    };
  },
  buildFetchRequest(req, apiKey, baseUrl) {
    const custom = baseUrl?.trim();
    const root = custom
      ? trimTrailingSlash(custom)
      : AI_PROVIDER_REGISTRY.jina!.endpoints!.fetch!;
    const locale = normalizeLocaleHeader(req.locale);
    const headers: Record<string, string> = {
      Accept: "application/json",
      "X-Return-Format": "markdown",
    };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    if (locale) headers["X-Locale"] = locale;
    return {
      url: `${root}/${req.url}`,
      method: "GET",
      headers,
    };
  },
  parseFetchResponse(rawText, requestedUrl) {
    const envelope = parseJson(rawText);
    const data = asRecord(envelope?.data);
    if (!data) return null;
    const content = typeof data.content === "string" ? data.content : "";
    const title =
      typeof data.title === "string" && data.title.trim()
        ? data.title
        : undefined;
    const url =
      typeof data.url === "string" && data.url.trim() ? data.url : requestedUrl;
    const dataUsage = asRecord(data.usage);
    const metaUsage = asRecord(asRecord(envelope?.meta)?.usage);
    const rootUsage = asRecord(envelope?.usage);
    const reportedTokens =
      readPositiveInt(dataUsage?.tokens) ??
      readPositiveInt(metaUsage?.tokens) ??
      readPositiveInt(rootUsage?.tokens);
    const tokens = reportedTokens ?? estimateTokensFromText(content);
    return {
      url,
      ...(title ? { title } : {}),
      content,
      meters: { tokens: String(tokens) },
      usage: { tokens },
      rawUsage: {
        reportedTokens: reportedTokens ?? null,
        estimated: reportedTokens === undefined,
        contentLength: content.length,
      },
    };
  },
};

const tavilyAdapter: WebProviderAdapter = {
  buildSearchRequest(req, apiKey, baseUrl) {
    const root = baseUrl?.trim()
      ? trimTrailingSlash(baseUrl.trim())
      : AI_PROVIDER_REGISTRY.tavily!.baseUrl!;
    const site = normalizeSiteFilter(req.site);
    const count = Math.min(
      Math.max(req.count ?? DEFAULT_SEARCH_COUNT, 1),
      MAX_SEARCH_COUNT,
    );
    const headers: Record<string, string> = {
      Accept: "application/json",
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    };
    const body = JSON.stringify({
      query: req.query.trim(),
      search_depth: "basic",
      include_usage: true,
      max_results: count,
      ...(site ? { include_domains: [site] } : {}),
    });
    return { url: `${root}/search`, method: "POST", headers, body };
  },
  parseSearchResponse(rawText, count) {
    const payload = parseJson(rawText);
    if (!payload || !Array.isArray(payload.results)) return null;
    const results: WebSearchResultItem[] = payload.results
      .slice(0, count)
      .map((item) => {
        const rec = asRecord(item);
        const content = typeof rec?.content === "string" ? rec.content : "";
        return {
          title: typeof rec?.title === "string" ? rec.title : "",
          url: typeof rec?.url === "string" ? rec.url : "",
          description: truncateSnippet(content),
        };
      });
    return {
      results,
      meters: { requests: "1" },
      usage: { requests: 1 },
      rawUsage: {
        resultCount: results.length,
        ...(asRecord(payload.usage) ? { providerUsage: payload.usage } : {}),
      },
    };
  },
  buildFetchRequest(req, apiKey, baseUrl) {
    const root = baseUrl?.trim()
      ? trimTrailingSlash(baseUrl.trim())
      : AI_PROVIDER_REGISTRY.tavily!.baseUrl!;
    const headers: Record<string, string> = {
      Accept: "application/json",
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    };
    return {
      url: `${root}/extract`,
      method: "POST",
      headers,
      body: JSON.stringify({
        urls: [req.url],
        extract_depth: "basic",
        include_usage: true,
      }),
    };
  },
  parseFetchResponse(rawText, requestedUrl) {
    const payload = parseJson(rawText);
    if (!payload || !Array.isArray(payload.results)) return null;
    const first = asRecord(payload.results[0]);
    if (!first) return null;
    const content =
      typeof first.raw_content === "string" ? first.raw_content : "";
    const url =
      typeof first.url === "string" && first.url.trim()
        ? first.url
        : requestedUrl;
    return {
      url,
      content,
      meters: { requests: "1" },
      usage: { requests: 1 },
      rawUsage: {
        contentLength: content.length,
        ...(asRecord(payload.usage) ? { providerUsage: payload.usage } : {}),
      },
    };
  },
};

const braveAdapter: WebProviderAdapter = {
  buildSearchRequest(req, apiKey, baseUrl) {
    const endpoint = baseUrl?.trim()
      ? `${trimTrailingSlash(baseUrl.trim())}/res/v1/web/search`
      : AI_PROVIDER_REGISTRY.brave!.baseUrl! +
        AI_PROVIDER_REGISTRY.brave!.endpoints!.search!;
    const site = normalizeSiteFilter(req.site);
    const count = Math.min(
      Math.max(req.count ?? DEFAULT_SEARCH_COUNT, 1),
      MAX_SEARCH_COUNT,
    );
    const params = new URLSearchParams({
      q: queryWithSite(req.query.trim(), site),
      count: String(count),
    });
    if (req.country) params.set("country", req.country.toLowerCase());
    if (req.language) params.set("search_lang", req.language);
    if (req.page && req.page > 1) {
      params.set("offset", String(Math.min(req.page - 1, 9)));
    }
    return {
      url: `${endpoint}?${params.toString()}`,
      method: "GET",
      headers: {
        Accept: "application/json",
        "X-Subscription-Token": apiKey,
      },
    };
  },
  parseSearchResponse(rawText, count) {
    const payload = parseJson(rawText);
    const web = asRecord(payload?.web);
    if (!web || !Array.isArray(web.results)) return null;
    const results: WebSearchResultItem[] = web.results
      .slice(0, count)
      .map((item) => {
        const rec = asRecord(item);
        return {
          title: typeof rec?.title === "string" ? rec.title : "",
          url: typeof rec?.url === "string" ? rec.url : "",
          description: truncateSnippet(
            typeof rec?.description === "string" ? rec.description : "",
          ),
        };
      });
    return {
      results,
      meters: { requests: "1" },
      usage: { requests: 1 },
      rawUsage: { resultCount: results.length },
    };
  },
};

const serperAdapter: WebProviderAdapter = {
  buildSearchRequest(req, apiKey, baseUrl) {
    const endpoint = baseUrl?.trim()
      ? `${trimTrailingSlash(baseUrl.trim())}/search`
      : AI_PROVIDER_REGISTRY.serper!.baseUrl! +
        AI_PROVIDER_REGISTRY.serper!.endpoints!.search!;
    const site = normalizeSiteFilter(req.site);
    const count = Math.min(
      Math.max(req.count ?? DEFAULT_SEARCH_COUNT, 1),
      MAX_SEARCH_COUNT,
    );
    const body = JSON.stringify({
      q: queryWithSite(req.query.trim(), site),
      num: count,
      ...(req.country ? { gl: req.country.toLowerCase() } : {}),
      ...(req.language ? { hl: req.language } : {}),
      ...(req.location ? { location: req.location } : {}),
      ...(req.page ? { page: req.page } : {}),
    });
    return {
      url: endpoint,
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "X-API-KEY": apiKey,
      },
      body,
    };
  },
  parseSearchResponse(rawText, count) {
    const payload = parseJson(rawText);
    if (!payload || !Array.isArray(payload.organic)) return null;
    const results: WebSearchResultItem[] = payload.organic
      .slice(0, count)
      .map((item) => {
        const rec = asRecord(item);
        return {
          title: typeof rec?.title === "string" ? rec.title : "",
          url: typeof rec?.link === "string" ? rec.link : "",
          description: truncateSnippet(
            typeof rec?.snippet === "string" ? rec.snippet : "",
          ),
        };
      });
    return {
      results,
      meters: { requests: "1" },
      usage: { requests: 1 },
      rawUsage: { resultCount: results.length },
    };
  },
};

export const WEB_PROVIDER_ADAPTERS: Record<string, WebProviderAdapter> = {
  jina: jinaAdapter,
  tavily: tavilyAdapter,
  brave: braveAdapter,
  serper: serperAdapter,
};

export interface WebRequestOptions {
  authContext: GatewayAuthContext;
  idempotencyKey: string;
  accountId?: string;
  featureId?: string;
  byokMode?: ByokMode;
  byokApiKey?: string;
  allowPurchasedCredits?: boolean;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

async function fetchWebProvider(
  spec: UpstreamRequestSpec,
  fetchImpl: typeof fetch,
  byok: boolean,
  signal?: AbortSignal,
) {
  let response: Response;
  try {
    response = await fetchImpl(spec.url, {
      method: spec.method,
      headers: spec.headers,
      body: spec.body,
      signal: buildAbortSignal(signal),
    });
  } catch {
    throw new UpstreamFailure({ status: 503, code: "PROVIDER_FAILED" }, true);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new UpstreamFailure(
      mapProviderHttpError(byok, response.status, { invalidRequest: true }),
    );
  }
  try {
    return await readBoundedText(response);
  } catch {
    throw new UpstreamFailure({ status: 503, code: "PROVIDER_FAILED" });
  }
}

export async function handleWebSearchHttp(
  service: GatewayService,
  options: WebRequestOptions & { body: WebSearchRequest },
): Promise<WebSearchResponse> {
  const { authContext, body } = options;
  const count = Math.min(
    Math.max(body.count ?? DEFAULT_SEARCH_COUNT, 1),
    MAX_SEARCH_COUNT,
  );
  normalizeSiteFilter(body.site);
  const { accountId, featureId, model } = await service.resolveWebTarget(
    authContext,
    "search",
    body.model,
    options.accountId,
    options.featureId,
  );
  const adapter = WEB_PROVIDER_ADAPTERS[model.provider];
  if (!adapter) throw new BadRequestException({ code: "UNSUPPORTED_PROVIDER" });

  const searchHoldMeters = getAiProviderSpec(model.provider)?.operations[
    "web.search"
  ]?.estimate;
  if (!searchHoldMeters)
    throw new BadRequestException({ code: "UNSUPPORTED_OPERATION" });

  return executeOperation(
    service,
    options,
    {
      accountId,
      featureId,
      modelId: model.id,
      provider: model.provider,
    },
    requestFingerprint({
      op: "web.search",
      productId: authContext.productId,
      accountId,
      featureId,
      modelId: model.id,
      query: body.query.trim(),
      count,
      country: body.country ?? null,
      language: body.language ?? null,
      location: body.location ?? null,
      page: body.page ?? null,
      site: body.site ?? null,
    }),
    {
      estimateHold: () => ({
        meters: searchHoldMeters,
        dimensions: { operation: "search" },
      }),
      async execute({ credentials, signal }) {
        const spec = adapter.buildSearchRequest(
          { ...body, count },
          credentials.keys[model.provider] ?? "",
          credentials.configs[model.provider]?.baseUrl,
        );
        const raw = await fetchWebProvider(
          spec,
          options.fetchImpl ?? fetch,
          credentials.mode === "byok",
          signal,
        );
        const parsed = adapter.parseSearchResponse(raw, count);
        if (!parsed)
          throw new UpstreamFailure({ status: 503, code: "PROVIDER_FAILED" });
        return {
          response: {
            results: parsed.results,
            provider: model.provider,
            model: model.model,
            usage: parsed.usage,
          },
          usage: {
            meters: parsed.meters,
            dimensions: { operation: "search" },
            rawUsage: parsed.rawUsage,
            status: "ok",
          },
        };
      },
    },
  );
}

export async function handleWebFetchHttp(
  service: GatewayService,
  options: WebRequestOptions & { body: WebFetchRequest },
): Promise<WebFetchResponse> {
  const { authContext, body } = options;
  normalizeLocaleHeader(body.locale);
  const { accountId, featureId, model } = await service.resolveWebTarget(
    authContext,
    "fetch",
    body.model,
    options.accountId,
    options.featureId,
  );
  const adapter = WEB_PROVIDER_ADAPTERS[model.provider];
  if (!adapter) throw new BadRequestException({ code: "UNSUPPORTED_PROVIDER" });
  const { buildFetchRequest, parseFetchResponse } = adapter;
  const fetchHoldMeters = getAiProviderSpec(model.provider)?.operations[
    "web.fetch"
  ]?.estimate;
  if (!buildFetchRequest || !parseFetchResponse || !fetchHoldMeters)
    throw new BadRequestException({ code: "UNSUPPORTED_OPERATION" });

  return executeOperation(
    service,
    options,
    {
      accountId,
      featureId,
      modelId: model.id,
      provider: model.provider,
    },
    requestFingerprint({
      op: "web.fetch",
      productId: authContext.productId,
      accountId,
      featureId,
      modelId: model.id,
      url: body.url,
      locale: body.locale ?? null,
    }),
    {
      estimateHold: () => ({
        meters: fetchHoldMeters,
        dimensions: { operation: "fetch" },
      }),
      async execute({ credentials, signal }) {
        const spec = buildFetchRequest(
          body,
          credentials.keys[model.provider] ?? "",
          credentials.configs[model.provider]?.baseUrl,
        );
        const raw = await fetchWebProvider(
          spec,
          options.fetchImpl ?? fetch,
          credentials.mode === "byok",
          signal,
        );
        const parsed = parseFetchResponse(raw, body.url);
        if (!parsed)
          throw new UpstreamFailure({ status: 503, code: "PROVIDER_FAILED" });
        return {
          response: {
            url: parsed.url,
            ...(parsed.title ? { title: parsed.title } : {}),
            content: parsed.content,
            provider: model.provider,
            model: model.model,
            usage: parsed.usage,
          },
          usage: {
            meters: parsed.meters,
            dimensions: { operation: "fetch" },
            rawUsage: parsed.rawUsage,
            status: "ok",
          },
        };
      },
    },
  );
}
