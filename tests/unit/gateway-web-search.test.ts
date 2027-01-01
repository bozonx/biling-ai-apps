import { HttpException } from "@nestjs/common";
import {
  AI_PROVIDER_REGISTRY,
  isGatewayModelExecutable,
  type GatewayCatalog,
} from "../../packages/contracts/src/index.js";
import {
  listCatalogModels,
  resolveWebTarget,
} from "../../apps/gateway/src/model-resolver.js";
import {
  handleWebFetchHttp,
  handleWebSearchHttp,
  normalizeLocaleHeader,
  normalizeSiteFilter,
} from "../../apps/gateway/src/web-search.js";
import type { GatewayService } from "../../apps/gateway/src/gateway.service.js";

type SpyFn<T extends (...args: never[]) => unknown> = ((
  ...args: unknown[]
) => ReturnType<T>) & {
  mock: { calls: unknown[][] };
};

function makeSpy<T extends (...args: never[]) => unknown>(impl: T): SpyFn<T> {
  const calls: unknown[][] = [];
  const fn = ((...args: unknown[]) => {
    calls.push(args);
    return impl(...(args as Parameters<T>));
  }) as SpyFn<T>;
  fn.mock = { calls };
  return fn;
}

const ACCOUNT_ID = "0193a000-0000-7000-8000-000000000002";
const PRODUCT_ID = "0193a000-0000-7000-8000-000000000001";
const SEARCH_FEATURE_ID = "0193a000-0000-7000-8000-000000000009";
const FETCH_FEATURE_ID = "0193a000-0000-7000-8000-00000000000a";

const JINA_SEARCH_MODEL_ID = "0193a000-0000-7000-8000-000000000401";
const JINA_READER_MODEL_ID = "0193a000-0000-7000-8000-000000000402";
const TAVILY_SEARCH_MODEL_ID = "0193a000-0000-7000-8000-000000000403";
const TAVILY_EXTRACT_MODEL_ID = "0193a000-0000-7000-8000-000000000404";
const BRAVE_SEARCH_MODEL_ID = "0193a000-0000-7000-8000-000000000405";
const SERPER_SEARCH_MODEL_ID = "0193a000-0000-7000-8000-000000000406";

const AUTH_CTX = {
  mode: "s2s" as const,
  productId: PRODUCT_ID,
  productCode: "tyco",
  principalKey: "s2s:test",
};

const baseCaps = {
  canUseImages: false,
  canUseAudio: false,
  canUseVideo: false,
  canUsePdf: false,
  canUseTools: false,
  supportsReasoning: false,
  supportsStructuredOutput: false,
  supportsWebSearch: false,
  supportsDiarization: false,
};

const TEST_CATALOG: GatewayCatalog = {
  models: [
    {
      id: JINA_SEARCH_MODEL_ID,
      provider: "jina",
      model: "search",
      variant: "standard",
      kind: "search",
      status: "active",
      hasActivePrice: true,
      displayName: "Jina Search",
      ...baseCaps,
    },
    {
      id: JINA_READER_MODEL_ID,
      provider: "jina",
      model: "reader",
      variant: "standard",
      kind: "search",
      status: "active",
      hasActivePrice: true,
      displayName: "Jina Reader",
      ...baseCaps,
    },
    {
      id: TAVILY_SEARCH_MODEL_ID,
      provider: "tavily",
      model: "search",
      variant: "standard",
      kind: "search",
      status: "active",
      hasActivePrice: true,
      displayName: "Tavily Search",
      ...baseCaps,
    },
    {
      id: TAVILY_EXTRACT_MODEL_ID,
      provider: "tavily",
      model: "extract",
      variant: "standard",
      kind: "search",
      status: "active",
      hasActivePrice: true,
      displayName: "Tavily Extract",
      ...baseCaps,
    },
    {
      id: BRAVE_SEARCH_MODEL_ID,
      provider: "brave",
      model: "search",
      variant: "standard",
      kind: "search",
      status: "active",
      hasActivePrice: true,
      displayName: "Brave Web Search",
      ...baseCaps,
    },
    {
      id: SERPER_SEARCH_MODEL_ID,
      provider: "serper",
      model: "search",
      variant: "standard",
      kind: "search",
      status: "active",
      hasActivePrice: true,
      displayName: "Serper Google Search",
      ...baseCaps,
    },
  ],
  features: [
    {
      id: SEARCH_FEATURE_ID,
      key: "web.search",
      defaultModelId: JINA_SEARCH_MODEL_ID,
    },
    {
      id: FETCH_FEATURE_ID,
      key: "web.fetch",
      defaultModelId: JINA_READER_MODEL_ID,
    },
  ],
};

function makeFakeService(overrides?: {
  execMode?: "platform" | "byok";
  apiKey?: string;
  outboxFindExisting?: (key: string) => Promise<{
    fingerprint: string;
    response: Record<string, unknown> | null;
  } | null>;
}) {
  const reserveMetered = makeSpy(async () => ({ hold: { id: "hold-1" } }));
  const authorizeByok = makeSpy(async () => ({ allowed: true as const }));
  const recordByokUsageDurable = makeSpy(async () => undefined);
  const reportDiscrepancy = makeSpy(async () => undefined);
  const outboxStore = new Map<
    string,
    { fingerprint: string; response: Record<string, unknown> | null }
  >();
  const findExisting = makeSpy(async (key: string) => {
    if (overrides?.outboxFindExisting) return overrides.outboxFindExisting(key);
    return outboxStore.get(key) ?? null;
  });
  const begin = makeSpy(async (key: string, fingerprint: string) => {
    if (outboxStore.has(key)) {
      return { created: false, response: outboxStore.get(key)!.response };
    }
    outboxStore.set(key, { fingerprint, response: null });
    return { created: true, response: null };
  });
  const enqueue = makeSpy(
    async (
      key: string,
      _payload: unknown,
      response: Record<string, unknown>,
    ) => {
      const entry = outboxStore.get(key);
      if (entry) entry.response = response;
    },
  );
  const flush = makeSpy(async () => undefined);

  const service = {
    resolveWebTarget: async (
      _auth: unknown,
      operation: "search" | "fetch",
      requestedModel?: string,
      _accountId?: string,
      headerFeatureId?: string,
    ) =>
      resolveWebTarget(
        TEST_CATALOG,
        ACCOUNT_ID,
        operation,
        requestedModel,
        headerFeatureId,
      ),
    resolveExecutionContext: async (
      _auth: unknown,
      _accountId: string,
      provider: string,
    ) => ({
      mode: overrides?.execMode ?? "platform",
      keys: { [provider]: overrides?.apiKey ?? "test-api-key" },
      configs: {},
    }),
    billing: {
      reserveMetered,
      authorizeByok,
      reportDiscrepancy,
    },
    outbox: {
      findExisting,
      begin,
      enqueue,
      flush,
    },
    recordByokUsageDurable,
    rethrowBilling: (error: unknown) => {
      throw error;
    },
  } as unknown as GatewayService;

  return {
    service,
    spies: {
      reserveMetered,
      authorizeByok,
      recordByokUsageDurable,
      reportDiscrepancy,
      findExisting,
      begin,
      enqueue,
      flush,
    },
  };
}

describe("web search contracts and model resolver", () => {
  it("registers all web search providers as executable", () => {
    for (const provider of ["jina", "tavily", "brave", "serper"]) {
      expect(AI_PROVIDER_REGISTRY[provider]).toBeDefined();
      expect(
        isGatewayModelExecutable({
          provider,
          kind: "search",
          variant: "standard",
        }),
      ).toBe(true);
    }
  });

  it("lists search models when filtering by kind=search", () => {
    const listed = listCatalogModels(
      TEST_CATALOG,
      { jina: "k1", tavily: "k2" },
      "search",
    );
    expect(listed.data.map((m) => m.id)).toEqual([
      "jina/search",
      "jina/reader",
      "tavily/search",
      "tavily/extract",
      "brave/search",
      "serper/search",
    ]);
    expect(listed.data[0]?.configured).toBe(true);
    expect(listed.data[4]?.configured).toBe(false);
  });

  it("resolves default models for search and fetch operations", () => {
    const searchTarget = resolveWebTarget(TEST_CATALOG, ACCOUNT_ID, "search");
    expect(searchTarget.model.id).toBe(JINA_SEARCH_MODEL_ID);
    expect(searchTarget.featureId).toBe(SEARCH_FEATURE_ID);

    const fetchTarget = resolveWebTarget(TEST_CATALOG, ACCOUNT_ID, "fetch");
    expect(fetchTarget.model.id).toBe(JINA_READER_MODEL_ID);
    expect(fetchTarget.featureId).toBe(FETCH_FEATURE_ID);
  });

  it("selects a fetch model from its capabilities when no default model is configured", () => {
    const catalog = {
      ...TEST_CATALOG,
      models: TEST_CATALOG.models.map((model) => ({
        ...model,
        model: model.id === JINA_READER_MODEL_ID ? "document-v2" : model.model,
        capabilities: {
          operations: [model.id === JINA_READER_MODEL_ID ? "fetch" : "search"],
        },
      })),
      features: TEST_CATALOG.features.map((feature) => ({
        ...feature,
        defaultModelId: null,
      })),
    };
    expect(resolveWebTarget(catalog, ACCOUNT_ID, "fetch").model.id).toBe(
      JINA_READER_MODEL_ID,
    );
  });

  it("normalizes site and locale headers", () => {
    expect(normalizeSiteFilter("site:example.com")).toBe("example.com");
    expect(normalizeSiteFilter("  docs.rs  ")).toBe("docs.rs");
    expect(normalizeLocaleHeader(" en-US ")).toBe("en-US");
    expect(() => normalizeSiteFilter("bad site.com")).toThrow();
    expect(() => normalizeLocaleHeader("en US")).toThrow();
  });
});

describe("web search gateway handlers", () => {
  it("handles token-based jina search and commits reported tokens", async () => {
    const { service, spies } = makeFakeService();
    const longDesc = "a".repeat(1200);
    const fetchMock = makeSpy(async (url: string, init?: RequestInit) => {
      expect(url).toBe("https://s.jina.ai/");
      expect(init?.method).toBe("POST");
      const headers = init?.headers as Record<string, string>;
      expect(headers["X-Site"]).toBe("example.com");
      expect(headers.Authorization).toBe("Bearer test-api-key");
      return new Response(
        JSON.stringify({
          data: [
            {
              title: "One",
              url: "https://example.com/1",
              description: longDesc,
            },
          ],
          meta: { usage: { tokens: 1234 } },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const res = await handleWebSearchHttp(service, {
      authContext: AUTH_CTX,
      idempotencyKey: "key-jina-1",
      body: { query: "hello", count: 3, site: "site:example.com" },
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(res.provider).toBe("jina");
    expect(res.model).toBe("search");
    expect(res.usage).toEqual({ tokens: 1234 });
    expect(res.results[0]?.description.length).toBe(1003);
    expect(spies.reserveMetered.mock.calls[0]?.[1]).toMatchObject({
      meters: { tokens: "20000" },
    });
    expect(spies.enqueue.mock.calls[0]?.[1]).toMatchObject({
      action: "commit",
      usage: { meters: { tokens: "1234" }, status: "ok" },
    });
  });

  it("uses fallback token estimate for jina fetch when usage is absent", async () => {
    const { service, spies } = makeFakeService();
    const content = "x".repeat(400);
    const fetchMock = makeSpy(async (url: string, init?: RequestInit) => {
      expect(url).toBe("https://r.jina.ai/https://example.com/page");
      const headers = init?.headers as Record<string, string>;
      expect(headers["X-Locale"]).toBe("ru-RU");
      return new Response(
        JSON.stringify({
          data: {
            url: "https://example.com/page",
            title: "Example Page",
            content,
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const res = await handleWebFetchHttp(service, {
      authContext: AUTH_CTX,
      idempotencyKey: "key-jina-fetch-1",
      body: { url: "https://example.com/page", locale: "ru-RU" },
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(res.title).toBe("Example Page");
    expect(res.content).toBe(content);
    expect(res.usage).toEqual({ tokens: 100 });
    expect(spies.reserveMetered.mock.calls[0]?.[1]).toMatchObject({
      meters: { tokens: "50000" },
    });
    expect(spies.enqueue.mock.calls[0]?.[1]).toMatchObject({
      usage: { meters: { tokens: "100" }, status: "ok" },
    });
  });

  it("handles request-based tavily search and extract", async () => {
    const { service, spies } = makeFakeService();
    const searchFetch = makeSpy(async (url: string) => {
      expect(url).toBe("https://api.tavily.com/search");
      return new Response(
        JSON.stringify({
          results: [
            { title: "T", url: "https://t.example", content: "snippet" },
          ],
        }),
        { status: 200 },
      );
    });

    const sRes = await handleWebSearchHttp(service, {
      authContext: AUTH_CTX,
      idempotencyKey: "key-tavily-s",
      body: { model: "tavily/search", query: "billing" },
      fetchImpl: searchFetch as unknown as typeof fetch,
    });
    expect(sRes.usage).toEqual({ requests: 1 });
    expect(sRes.results[0]).toEqual({
      title: "T",
      url: "https://t.example",
      description: "snippet",
    });
    expect(spies.reserveMetered.mock.calls[0]?.[1]).toMatchObject({
      meters: { requests: "1" },
    });

    const extractFetch = makeSpy(async (url: string) => {
      expect(url).toBe("https://api.tavily.com/extract");
      return new Response(
        JSON.stringify({
          results: [{ url: "https://t.example", raw_content: "# Hello" }],
        }),
        { status: 200 },
      );
    });
    const fRes = await handleWebFetchHttp(service, {
      authContext: AUTH_CTX,
      idempotencyKey: "key-tavily-f",
      body: { model: "tavily/extract", url: "https://t.example" },
      fetchImpl: extractFetch as unknown as typeof fetch,
    });
    expect(fRes.content).toBe("# Hello");
    expect(fRes.usage).toEqual({ requests: 1 });
  });

  it("handles request-based brave and serper search and rejects fetch", async () => {
    const { service } = makeFakeService();

    const braveFetch = makeSpy(async (url: string, init?: RequestInit) => {
      expect(url).toContain("https://api.search.brave.com/res/v1/web/search?");
      expect(
        (init?.headers as Record<string, string>)["X-Subscription-Token"],
      ).toBe("test-api-key");
      return new Response(
        JSON.stringify({
          web: {
            results: [
              { title: "B", url: "https://b.example", description: "brave" },
            ],
          },
        }),
        { status: 200 },
      );
    });
    const bRes = await handleWebSearchHttp(service, {
      authContext: AUTH_CTX,
      idempotencyKey: "key-brave-1",
      body: { model: "brave/search", query: "rust", site: "rust-lang.org" },
      fetchImpl: braveFetch as unknown as typeof fetch,
    });
    expect(bRes.results[0]?.title).toBe("B");
    expect(bRes.usage).toEqual({ requests: 1 });

    const serperFetch = makeSpy(async (url: string, init?: RequestInit) => {
      expect(url).toBe("https://google.serper.dev/search");
      expect((init?.headers as Record<string, string>)["X-API-KEY"]).toBe(
        "test-api-key",
      );
      return new Response(
        JSON.stringify({
          organic: [
            { title: "S", link: "https://s.example", snippet: "serper" },
          ],
        }),
        { status: 200 },
      );
    });
    const sRes = await handleWebSearchHttp(service, {
      authContext: AUTH_CTX,
      idempotencyKey: "key-serper-1",
      body: { model: "serper/search", query: "ts" },
      fetchImpl: serperFetch as unknown as typeof fetch,
    });
    expect(sRes.results[0]).toEqual({
      title: "S",
      url: "https://s.example",
      description: "serper",
    });

    await expect(
      handleWebFetchHttp(service, {
        authContext: AUTH_CTX,
        idempotencyKey: "key-brave-fetch",
        body: { model: "brave/search", url: "https://example.com" },
      }),
    ).rejects.toThrow(HttpException);

    await expect(
      handleWebFetchHttp(service, {
        authContext: AUTH_CTX,
        idempotencyKey: "key-serper-fetch",
        body: { model: "serper/search", url: "https://example.com" },
      }),
    ).rejects.toThrow(HttpException);
  });

  it("replays cached response for identical idempotency key and rejects conflict", async () => {
    const { service, spies } = makeFakeService();
    const fetchMock = makeSpy(
      async () =>
        new Response(
          JSON.stringify({
            data: [
              { title: "Cached", url: "https://c.example", description: "ok" },
            ],
            usage: { tokens: 50 },
          }),
          { status: 200 },
        ),
    );

    const first = await handleWebSearchHttp(service, {
      authContext: AUTH_CTX,
      idempotencyKey: "idem-1",
      body: { query: "same" },
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const second = await handleWebSearchHttp(service, {
      authContext: AUTH_CTX,
      idempotencyKey: "idem-1",
      body: { query: "same" },
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(second).toEqual(first);
    expect(fetchMock.mock.calls.length).toBe(1);
    expect(spies.reserveMetered.mock.calls.length).toBe(1);

    await expect(
      handleWebSearchHttp(service, {
        authContext: AUTH_CTX,
        idempotencyKey: "idem-1",
        body: { query: "different" },
        fetchImpl: fetchMock as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("supports BYOK mode and maps upstream 401/429 errors", async () => {
    const { service, spies } = makeFakeService({
      execMode: "byok",
      apiKey: "user-jina-key",
    });

    const authFailFetch = makeSpy(
      async () => new Response("nope", { status: 401 }),
    );
    await expect(
      handleWebSearchHttp(service, {
        authContext: AUTH_CTX,
        idempotencyKey: "byok-401",
        body: { query: "hello" },
        fetchImpl: authFailFetch as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({
      status: 401,
      response: { code: "BYOK_PROVIDER_AUTH_FAILED" },
    });
    expect(spies.authorizeByok.mock.calls.length).toBe(1);
    expect(spies.recordByokUsageDurable.mock.calls.length).toBe(1);

    const rateLimitFetch = makeSpy(
      async () => new Response("slow", { status: 429 }),
    );
    await expect(
      handleWebSearchHttp(service, {
        authContext: AUTH_CTX,
        idempotencyKey: "byok-429",
        body: { query: "hello" },
        fetchImpl: rateLimitFetch as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({
      status: 429,
      response: { code: "BYOK_PROVIDER_QUOTA_EXCEEDED" },
    });
  });

  it("reports discrepancy on network failure or abort", async () => {
    const { service, spies } = makeFakeService();
    const failFetch = makeSpy(async () => {
      throw new Error("aborted");
    });

    await expect(
      handleWebSearchHttp(service, {
        authContext: AUTH_CTX,
        idempotencyKey: "net-fail-1",
        body: { query: "hello" },
        fetchImpl: failFetch as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({
      status: 503,
      response: { code: "PROVIDER_FAILED" },
    });
    expect(spies.reportDiscrepancy.mock.calls.length).toBe(1);
    expect(spies.reportDiscrepancy.mock.calls[0]?.[2]).toBe(
      "provider_outcome_unknown",
    );
  });
});
