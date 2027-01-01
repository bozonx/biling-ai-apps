import {
  BadRequestException,
  ConflictException,
  HttpException,
  Logger,
  ServiceUnavailableException,
} from "@nestjs/common";
import { createHash } from "node:crypto";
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

const logger = new Logger("WebSearch");

const WEB_TIMEOUT_MS = 30_000;
const MAX_WEB_RESPONSE_BYTES = 10 * 1024 * 1024;
const DEFAULT_SEARCH_COUNT = 5;
const MAX_SEARCH_COUNT = 20;
const MAX_SEARCH_SNIPPET_LEN = 1000;

const JINA_SEARCH_HOLD_TOKENS = "20000";
const JINA_FETCH_HOLD_TOKENS = "50000";

const JINA_DEFAULT_SEARCH_ENDPOINT = "https://s.jina.ai/";
const JINA_DEFAULT_READER_BASE_URL = "https://r.jina.ai";
const TAVILY_DEFAULT_BASE_URL = "https://api.tavily.com";
const BRAVE_DEFAULT_SEARCH_ENDPOINT =
  "https://api.search.brave.com/res/v1/web/search";
const SERPER_DEFAULT_SEARCH_ENDPOINT = "https://google.serper.dev/search";

function hashValue(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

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

function mapProviderHttpError(
  isByok: boolean,
  status: number,
): { status: number; code: string } {
  if (isByok) {
    if (status === 429) {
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
  searchHoldMeters: Record<string, string>;
  fetchHoldMeters?: Record<string, string>;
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
  searchHoldMeters: { tokens: JINA_SEARCH_HOLD_TOKENS },
  fetchHoldMeters: { tokens: JINA_FETCH_HOLD_TOKENS },
  buildSearchRequest(req, apiKey, baseUrl) {
    const custom = baseUrl?.trim();
    const url = custom
      ? `${trimTrailingSlash(custom)}/`
      : JINA_DEFAULT_SEARCH_ENDPOINT;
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
      : JINA_DEFAULT_READER_BASE_URL;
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
  searchHoldMeters: { requests: "1" },
  fetchHoldMeters: { requests: "1" },
  buildSearchRequest(req, apiKey, baseUrl) {
    const root = baseUrl?.trim()
      ? trimTrailingSlash(baseUrl.trim())
      : TAVILY_DEFAULT_BASE_URL;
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
      rawUsage: { resultCount: results.length },
    };
  },
  buildFetchRequest(req, apiKey, baseUrl) {
    const root = baseUrl?.trim()
      ? trimTrailingSlash(baseUrl.trim())
      : TAVILY_DEFAULT_BASE_URL;
    const headers: Record<string, string> = {
      Accept: "application/json",
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    };
    return {
      url: `${root}/extract`,
      method: "POST",
      headers,
      body: JSON.stringify({ urls: [req.url] }),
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
      rawUsage: { contentLength: content.length },
    };
  },
};

const braveAdapter: WebProviderAdapter = {
  searchHoldMeters: { requests: "1" },
  buildSearchRequest(req, apiKey, baseUrl) {
    const endpoint = baseUrl?.trim()
      ? `${trimTrailingSlash(baseUrl.trim())}/res/v1/web/search`
      : BRAVE_DEFAULT_SEARCH_ENDPOINT;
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
  searchHoldMeters: { requests: "1" },
  buildSearchRequest(req, apiKey, baseUrl) {
    const endpoint = baseUrl?.trim()
      ? `${trimTrailingSlash(baseUrl.trim())}/search`
      : SERPER_DEFAULT_SEARCH_ENDPOINT;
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
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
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

  const {
    accountId,
    featureId,
    model: targetModel,
  } = await service.resolveWebTarget(
    authContext,
    "search",
    body.model,
    options.accountId,
    options.featureId,
  );

  const adapter = WEB_PROVIDER_ADAPTERS[targetModel.provider];
  if (!adapter) {
    throw new BadRequestException({ code: "UNSUPPORTED_PROVIDER" });
  }

  const execCtx = await service.resolveExecutionContext(
    authContext,
    accountId,
    targetModel.provider,
    options.byokMode,
    options.byokApiKey,
  );
  const isByok = execCtx.mode === "byok";
  const key = options.idempotencyKey;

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
        op: "web.search",
        productId: authContext.productId,
        accountId,
        featureId,
        modelId: targetModel.id,
        query: body.query.trim(),
        count,
        country: body.country ?? null,
        language: body.language ?? null,
        location: body.location ?? null,
        page: body.page ?? null,
        site: body.site ?? null,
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
        return existing.response as unknown as WebSearchResponse;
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
          meters: adapter.searchHoldMeters,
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
        return prior.response as unknown as WebSearchResponse;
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
  const baseUrl = execCtx.configs[targetModel.provider]?.baseUrl;
  const spec = adapter.buildSearchRequest({ ...body, count }, apiKey, baseUrl);
  const fetchFn = options.fetchImpl ?? fetch;

  let response: Response;
  try {
    response = await fetchFn(spec.url, {
      method: spec.method,
      headers: spec.headers,
      ...(spec.body !== undefined ? { body: spec.body } : {}),
      signal: buildAbortSignal(options.signal),
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    logger.warn(
      `Web search upstream failed (provider=${targetModel.provider}, model=${targetModel.model}, byok=${isByok}): ${reason}`,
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

  let rawText: string;
  try {
    rawText = await readBoundedText(response);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    logger.warn(
      `Web search body read failed (provider=${targetModel.provider}, model=${targetModel.model}, byok=${isByok}): ${reason}`,
    );
    const mapped = { status: 503, code: "PROVIDER_FAILED" };
    await recordError(mapped);
    throw new HttpException({ code: mapped.code }, mapped.status);
  }

  if (!response.ok) {
    const snippet = rawText.replace(/\s+/g, " ").trim().slice(0, 300);
    logger.warn(
      `Web search upstream returned HTTP ${response.status} (provider=${targetModel.provider}, model=${targetModel.model}, byok=${isByok}): ${snippet}`,
    );
    const mapped = mapProviderHttpError(isByok, response.status);
    await recordError(mapped);
    throw new HttpException({ code: mapped.code }, mapped.status);
  }

  const parsed = adapter.parseSearchResponse(rawText, count);
  if (!parsed) {
    logger.warn(
      `Web search upstream returned invalid payload (provider=${targetModel.provider}, model=${targetModel.model}, byok=${isByok})`,
    );
    const mapped = { status: 503, code: "PROVIDER_FAILED" };
    await recordError(mapped);
    throw new HttpException({ code: mapped.code }, mapped.status);
  }

  const result: WebSearchResponse = {
    results: parsed.results,
    provider: targetModel.provider,
    model: targetModel.model,
    usage: parsed.usage,
  };

  if (isByok) {
    await service.recordByokUsageDurable(authContext, key, {
      accountId,
      featureId,
      modelId: targetModel.id,
      meters: parsed.meters,
      rawUsage: parsed.rawUsage,
      status: "ok",
    });
  } else if (hold) {
    await service.outbox.enqueue(
      key,
      {
        holdId: hold.id,
        action: "commit",
        usage: {
          meters: parsed.meters,
          rawUsage: parsed.rawUsage,
          status: "ok",
        },
      },
      result as unknown as Record<string, unknown>,
    );
    void service.outbox.flush().catch(() => undefined);
  }

  return result;
}

export async function handleWebFetchHttp(
  service: GatewayService,
  options: WebRequestOptions & { body: WebFetchRequest },
): Promise<WebFetchResponse> {
  const { authContext, body } = options;
  normalizeLocaleHeader(body.locale);

  const {
    accountId,
    featureId,
    model: targetModel,
  } = await service.resolveWebTarget(
    authContext,
    "fetch",
    body.model,
    options.accountId,
    options.featureId,
  );

  const adapter = WEB_PROVIDER_ADAPTERS[targetModel.provider];
  if (!adapter) {
    throw new BadRequestException({ code: "UNSUPPORTED_PROVIDER" });
  }
  if (
    !adapter.buildFetchRequest ||
    !adapter.parseFetchResponse ||
    !adapter.fetchHoldMeters
  ) {
    throw new BadRequestException({ code: "UNSUPPORTED_OPERATION" });
  }

  const execCtx = await service.resolveExecutionContext(
    authContext,
    accountId,
    targetModel.provider,
    options.byokMode,
    options.byokApiKey,
  );
  const isByok = execCtx.mode === "byok";
  const key = options.idempotencyKey;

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
        op: "web.fetch",
        productId: authContext.productId,
        accountId,
        featureId,
        modelId: targetModel.id,
        url: body.url,
        locale: body.locale ?? null,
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
        return existing.response as unknown as WebFetchResponse;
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
          meters: adapter.fetchHoldMeters,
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
        return prior.response as unknown as WebFetchResponse;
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
  const baseUrl = execCtx.configs[targetModel.provider]?.baseUrl;
  const spec = adapter.buildFetchRequest(body, apiKey, baseUrl);
  const fetchFn = options.fetchImpl ?? fetch;

  let response: Response;
  try {
    response = await fetchFn(spec.url, {
      method: spec.method,
      headers: spec.headers,
      ...(spec.body !== undefined ? { body: spec.body } : {}),
      signal: buildAbortSignal(options.signal),
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    logger.warn(
      `Web fetch upstream failed (provider=${targetModel.provider}, model=${targetModel.model}, byok=${isByok}): ${reason}`,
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

  let rawText: string;
  try {
    rawText = await readBoundedText(response);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    logger.warn(
      `Web fetch body read failed (provider=${targetModel.provider}, model=${targetModel.model}, byok=${isByok}): ${reason}`,
    );
    const mapped = { status: 503, code: "PROVIDER_FAILED" };
    await recordError(mapped);
    throw new HttpException({ code: mapped.code }, mapped.status);
  }

  if (!response.ok) {
    const snippet = rawText.replace(/\s+/g, " ").trim().slice(0, 300);
    logger.warn(
      `Web fetch upstream returned HTTP ${response.status} (provider=${targetModel.provider}, model=${targetModel.model}, byok=${isByok}): ${snippet}`,
    );
    const mapped = mapProviderHttpError(isByok, response.status);
    await recordError(mapped);
    throw new HttpException({ code: mapped.code }, mapped.status);
  }

  const parsed = adapter.parseFetchResponse(rawText, body.url);
  if (!parsed) {
    logger.warn(
      `Web fetch upstream returned invalid payload (provider=${targetModel.provider}, model=${targetModel.model}, byok=${isByok})`,
    );
    const mapped = { status: 503, code: "PROVIDER_FAILED" };
    await recordError(mapped);
    throw new HttpException({ code: mapped.code }, mapped.status);
  }

  const result: WebFetchResponse = {
    url: parsed.url,
    ...(parsed.title ? { title: parsed.title } : {}),
    content: parsed.content,
    provider: targetModel.provider,
    model: targetModel.model,
    usage: parsed.usage,
  };

  if (isByok) {
    await service.recordByokUsageDurable(authContext, key, {
      accountId,
      featureId,
      modelId: targetModel.id,
      meters: parsed.meters,
      rawUsage: parsed.rawUsage,
      status: "ok",
    });
  } else if (hold) {
    await service.outbox.enqueue(
      key,
      {
        holdId: hold.id,
        action: "commit",
        usage: {
          meters: parsed.meters,
          rawUsage: parsed.rawUsage,
          status: "ok",
        },
      },
      result as unknown as Record<string, unknown>,
    );
    void service.outbox.flush().catch(() => undefined);
  }

  return result;
}
