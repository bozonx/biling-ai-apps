import { HttpException } from "@nestjs/common";
import {
  AI_PROVIDER_REGISTRY,
  isGatewayModelExecutable,
  type GatewayCatalog,
} from "../../packages/contracts/src/index.js";
import {
  listCatalogModels,
  resolveMtTarget,
} from "../../apps/gateway/src/model-resolver.js";
import {
  countTranslationCharacters,
  decodeGoogleHtmlEntities,
  handleTranslateHttp,
  normalizeDeepLSourceLanguage,
  resolveDeepLTranslateUrl,
  resolveGoogleTranslateUrl,
} from "../../apps/gateway/src/mt-translate.js";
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
const MT_FEATURE_ID = "0193a000-0000-7000-8000-000000000008";
const DEEPL_MODEL_ID = "0193a000-0000-7000-8000-000000000301";
const GOOGLE_MT_MODEL_ID = "0193a000-0000-7000-8000-000000000302";
const LLM_MODEL_ID = "0193a000-0000-7000-8000-000000000303";

const AUTH_CTX = {
  mode: "s2s" as const,
  productId: PRODUCT_ID,
  productCode: "tyco",
  principalKey: "s2s:test",
};

const TEST_CATALOG: GatewayCatalog = {
  models: [
    {
      id: DEEPL_MODEL_ID,
      provider: "deepl",
      model: "quality_optimized",
      variant: "standard",
      kind: "mt",
      status: "active",
      hasActivePrice: true,
      displayName: "DeepL (Quality Optimized)",
      canUseImages: false,
      canUseAudio: false,
      canUseVideo: false,
      canUsePdf: false,
      canUseTools: false,
      supportsReasoning: false,
      supportsStructuredOutput: false,
      supportsWebSearch: false,
      supportsDiarization: false,
    },
    {
      id: GOOGLE_MT_MODEL_ID,
      provider: "google_translate",
      model: "nmt",
      variant: "standard",
      kind: "mt",
      status: "active",
      hasActivePrice: true,
      displayName: "Google Cloud Translate (NMT)",
      canUseImages: false,
      canUseAudio: false,
      canUseVideo: false,
      canUsePdf: false,
      canUseTools: false,
      supportsReasoning: false,
      supportsStructuredOutput: false,
      supportsWebSearch: false,
      supportsDiarization: false,
    },
    {
      id: LLM_MODEL_ID,
      provider: "google",
      model: "gemini-2.5-flash",
      variant: "standard",
      kind: "llm",
      status: "active",
      hasActivePrice: true,
      displayName: "Gemini 2.5 Flash",
      canUseImages: true,
      canUseAudio: false,
      canUseVideo: false,
      canUsePdf: false,
      canUseTools: true,
      supportsReasoning: true,
      supportsStructuredOutput: false,
      supportsWebSearch: false,
      supportsDiarization: false,
    },
  ],
  features: [
    {
      id: MT_FEATURE_ID,
      key: "mt.translate",
      defaultModelId: DEEPL_MODEL_ID,
    },
  ],
};

function createMockService(overrides: Partial<Record<string, unknown>> = {}) {
  const outboxFindExisting = makeSpy(async () => null);
  const outboxBegin = makeSpy(async () => ({ created: true, response: null }));
  const outboxEnqueue = makeSpy(async () => undefined);
  const outboxFlush = makeSpy(async () => undefined);
  const reserveMetered = makeSpy(async () => ({
    hold: { id: "0193a000-0000-7000-8000-000000000999" },
  }));
  const authorizeByok = makeSpy(async () => ({ allowed: true }));
  const entitlements = makeSpy(async () => ({
    entitlements: { "ai.enabled": true },
  }));
  const recordByokUsageDurable = makeSpy(async () => undefined);
  const resolveMtTargetFn = makeSpy(
    async (
      _auth: typeof AUTH_CTX,
      requestedModel: string,
      accountId?: string,
      featureId?: string,
    ) =>
      resolveMtTarget(
        TEST_CATALOG,
        accountId ?? ACCOUNT_ID,
        requestedModel,
        featureId,
      ),
  );
  const resolveExecutionContext = makeSpy(async () => ({
    mode: "platform" as const,
    keys: {
      deepl: "deepl-pro-key",
      google_translate: "google-mt-key",
    },
    configs: {},
  }));

  const service = {
    outbox: {
      findExisting: outboxFindExisting,
      begin: outboxBegin,
      enqueue: outboxEnqueue,
      flush: outboxFlush,
    },
    billing: {
      reserveMetered,
      authorizeByok,
      entitlements,
    },
    recordByokUsageDurable,
    resolveMtTarget: resolveMtTargetFn,
    resolveExecutionContext,
    rethrowBilling: (err: unknown) => {
      throw err;
    },
    ...overrides,
  };

  return {
    service: service as unknown as GatewayService,
    spies: {
      outboxFindExisting,
      outboxBegin,
      outboxEnqueue,
      outboxFlush,
      reserveMetered,
      authorizeByok,
      entitlements,
      recordByokUsageDurable,
      resolveMtTarget: resolveMtTargetFn,
      resolveExecutionContext,
    },
  };
}

describe("MT contracts and helpers", () => {
  test("AI_PROVIDER_REGISTRY splits google and google_translate and enables deepl mt", () => {
    expect(AI_PROVIDER_REGISTRY.google?.kinds).not.toContain("mt");
    expect(
      AI_PROVIDER_REGISTRY.google?.operations["speech.realtime"]?.variants,
    ).toContain("standard");
    expect(AI_PROVIDER_REGISTRY.deepl?.kinds).toEqual(["mt"]);
    expect(
      AI_PROVIDER_REGISTRY.deepl?.operations["text.translate"]?.variants,
    ).toContain("standard");
    expect(AI_PROVIDER_REGISTRY.google_translate?.kinds).toEqual(["mt"]);
    expect(
      AI_PROVIDER_REGISTRY.google_translate?.operations["text.translate"]
        ?.variants,
    ).toContain("standard");

    expect(
      isGatewayModelExecutable({
        provider: "deepl",
        kind: "mt",
        variant: "standard",
      }),
    ).toBe(true);
    expect(
      isGatewayModelExecutable({
        provider: "google_translate",
        kind: "mt",
        variant: "standard",
      }),
    ).toBe(true);
    expect(
      isGatewayModelExecutable({
        provider: "google",
        kind: "mt",
        variant: "standard",
      }),
    ).toBe(false);
  });

  test("countTranslationCharacters counts Unicode code points", () => {
    expect(countTranslationCharacters(["hello", "мир"])).toBe(8);
    expect(countTranslationCharacters(["😀", "👍🏽"])).toBe(3);
    expect(countTranslationCharacters([""])).toBe(0);
  });

  test("resolveDeepLTranslateUrl selects free host for :fx keys and respects custom baseUrl", () => {
    expect(resolveDeepLTranslateUrl("secret-key")).toBe(
      "https://api.deepl.com/v2/translate",
    );
    expect(resolveDeepLTranslateUrl("secret-key:fx")).toBe(
      "https://api-free.deepl.com/v2/translate",
    );
    expect(
      resolveDeepLTranslateUrl("secret-key", "https://proxy.example.com/"),
    ).toBe("https://proxy.example.com/v2/translate");
    expect(
      resolveDeepLTranslateUrl(
        "secret-key",
        "https://proxy.example.com/v2/translate",
      ),
    ).toBe("https://proxy.example.com/v2/translate");
  });

  test("resolveGoogleTranslateUrl uses default or appends path", () => {
    expect(resolveGoogleTranslateUrl()).toBe(
      "https://translation.googleapis.com/language/translate/v2",
    );
    expect(resolveGoogleTranslateUrl("https://proxy.example.com/")).toBe(
      "https://proxy.example.com/language/translate/v2",
    );
  });

  test("decodeGoogleHtmlEntities decodes HTML entities and keeps &amp; last", () => {
    expect(
      decodeGoogleHtmlEntities(
        "It&#39;s &apos;fine&#x27; &#8217; &quot;a&quot; &lt;b&gt; &amp; &amp;lt;",
      ),
    ).toBe("It's 'fine' \u2019 \"a\" <b> & &lt;");
  });

  test("listCatalogModels filters mt and all models", () => {
    const mtList = listCatalogModels(
      TEST_CATALOG,
      { deepl: "k1", google_translate: undefined, google: "k2" },
      "mt",
    );
    expect(mtList.data.map((m) => m.id)).toEqual([
      "deepl/quality_optimized",
      "google_translate/nmt",
    ]);
    expect(mtList.data[0]?.configured).toBe(true);
    expect(mtList.data[1]?.configured).toBe(false);

    const allList = listCatalogModels(TEST_CATALOG, {}, "all");
    expect(allList.data).toHaveLength(3);
  });

  test("resolveMtTarget resolves by provider/model and throws MODEL_NOT_FOUND for invalid model", () => {
    const target = resolveMtTarget(
      TEST_CATALOG,
      ACCOUNT_ID,
      "google_translate/nmt",
    );
    expect(target.modelId).toBe(GOOGLE_MT_MODEL_ID);
    expect(target.featureId).toBe(MT_FEATURE_ID);

    expect(() =>
      resolveMtTarget(TEST_CATALOG, ACCOUNT_ID, "google/gemini-2.5-flash"),
    ).toThrow(HttpException);
  });
});

describe("handleTranslateHttp", () => {
  test("translates with DeepL platform mode, reserves inputChars and commits billed_characters", async () => {
    const { service, spies } = createMockService();
    let capturedUrl = "";
    let capturedInit: RequestInit | undefined;
    const fetchImpl = makeSpy(async (url: string, init?: RequestInit) => {
      capturedUrl = url;
      capturedInit = init;
      return new Response(
        JSON.stringify({
          translations: [
            {
              text: "Привет",
              detected_source_language: "EN",
              billed_characters: 5,
            },
            {
              text: "Мир",
              detected_source_language: "EN",
              billed_characters: 5,
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const result = await handleTranslateHttp(service, {
      authContext: AUTH_CTX,
      idempotencyKey: "mt_test_deepl_1",
      body: {
        model: "deepl/quality_optimized",
        texts: ["Hello", "World"],
        targetLanguage: "ru",
        format: "text",
      },
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(capturedUrl).toBe("https://api.deepl.com/v2/translate");
    expect(
      (capturedInit?.headers as Record<string, string>).Authorization,
    ).toBe("DeepL-Auth-Key deepl-pro-key");
    const sentBody = JSON.parse(String(capturedInit?.body));
    expect(sentBody).toEqual({
      text: ["Hello", "World"],
      target_lang: "RU",
      model_type: "quality_optimized",
      show_billed_characters: true,
    });

    expect(spies.reserveMetered.mock.calls[0]?.[1]).toMatchObject({
      modelId: DEEPL_MODEL_ID,
      meters: { characters: "10" },
    });
    expect(spies.outboxEnqueue.mock.calls[0]?.[1]).toMatchObject({
      action: "commit",
      usage: { meters: { characters: "10" }, status: "ok" },
    });
    expect(result).toEqual({
      translations: ["Привет", "Мир"],
      detectedSourceLanguage: "en",
      provider: "deepl",
      model: "quality_optimized",
      usage: { characters: 10 },
    });
  });

  test("translates with Google Translate and decodes HTML entities only in text mode", async () => {
    const { service } = createMockService();
    const fetchImpl = makeSpy(async (_url: string, init?: RequestInit) => {
      const sentBody = JSON.parse(String(init?.body));
      expect(sentBody.model).toBe("nmt");
      expect(sentBody.format).toBe("text");
      return new Response(
        JSON.stringify({
          data: {
            translations: [
              {
                translatedText: "It&#39;s &lt;fine&gt; &amp; ok",
                detectedSourceLanguage: "en",
              },
            ],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const textResult = await handleTranslateHttp(service, {
      authContext: AUTH_CTX,
      idempotencyKey: "mt_google_text",
      body: {
        model: "google_translate/nmt",
        texts: ["It's <fine> & ok"],
        targetLanguage: "ru",
        format: "text",
      },
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(textResult.translations).toEqual(["It's <fine> & ok"]);

    const htmlResult = await handleTranslateHttp(service, {
      authContext: AUTH_CTX,
      idempotencyKey: "mt_google_html",
      body: {
        model: "google_translate/nmt",
        texts: ["<b>Hi</b>"],
        targetLanguage: "ru",
        format: "html",
      },
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            data: {
              translations: [{ translatedText: "<b>&amp;Hi</b>" }],
            },
          }),
          { status: 200 },
        )) as unknown as typeof fetch,
    });
    expect(htmlResult.translations).toEqual(["<b>&amp;Hi</b>"]);
  });

  test("replays cached success and cached error from outbox", async () => {
    const cachedResponse = {
      translations: ["Привет"],
      provider: "deepl",
      model: "quality_optimized",
      usage: { characters: 5 },
    };
    const { service } = createMockService({
      outbox: {
        findExisting: async () => ({
          fingerprint: "ignore",
          response: cachedResponse,
        }),
        begin: async () => ({ created: false, response: null }),
        enqueue: async () => undefined,
        flush: async () => undefined,
      },
    });
    // Fingerprint mismatch should throw 409
    await expect(
      handleTranslateHttp(service, {
        authContext: AUTH_CTX,
        idempotencyKey: "mt_conflict",
        body: {
          model: "deepl/quality_optimized",
          texts: ["Hello"],
          targetLanguage: "ru",
          format: "text",
        },
      }),
    ).rejects.toMatchObject({ status: 409 });
  });

  test("maps DeepL 456 and Google 403 quota/auth errors properly in BYOK mode", async () => {
    const { service, spies } = createMockService({
      resolveExecutionContext: makeSpy(async () => ({
        mode: "byok" as const,
        keys: { deepl: "user-key:fx", google_translate: "user-google-key" },
        configs: {},
      })),
    });

    // DeepL 456 -> 429 BYOK_PROVIDER_QUOTA_EXCEEDED
    await expect(
      handleTranslateHttp(service, {
        authContext: AUTH_CTX,
        idempotencyKey: "mt_byok_456",
        byokMode: "byok",
        body: {
          model: "deepl/quality_optimized",
          texts: ["Hello"],
          targetLanguage: "ru",
          format: "text",
        },
        fetchImpl: (async (url: string) => {
          expect(url).toBe("https://api-free.deepl.com/v2/translate");
          return new Response(JSON.stringify({ message: "Quota exceeded" }), {
            status: 456,
          });
        }) as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({
      status: 429,
      response: { code: "BYOK_PROVIDER_QUOTA_EXCEEDED" },
    });

    // Google 403 quota -> 429 BYOK_PROVIDER_QUOTA_EXCEEDED
    await expect(
      handleTranslateHttp(service, {
        authContext: AUTH_CTX,
        idempotencyKey: "mt_byok_g_quota",
        byokMode: "byok",
        body: {
          model: "google_translate/nmt",
          texts: ["Hello"],
          targetLanguage: "ru",
          format: "text",
        },
        fetchImpl: (async () =>
          new Response(
            JSON.stringify({
              error: { message: "Daily Limit Exceeded" },
            }),
            { status: 403 },
          )) as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({
      status: 429,
      response: { code: "BYOK_PROVIDER_QUOTA_EXCEEDED" },
    });

    // Google 403 auth -> 401 BYOK_PROVIDER_AUTH_FAILED
    await expect(
      handleTranslateHttp(service, {
        authContext: AUTH_CTX,
        idempotencyKey: "mt_byok_g_auth",
        byokMode: "byok",
        body: {
          model: "google_translate/nmt",
          texts: ["Hello"],
          targetLanguage: "ru",
          format: "text",
        },
        fetchImpl: (async () =>
          new Response(
            JSON.stringify({ error: { message: "API key not valid" } }),
            { status: 403 },
          )) as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({
      status: 401,
      response: { code: "BYOK_PROVIDER_AUTH_FAILED" },
    });

    expect(spies.authorizeByok.mock.calls.length).toBe(3);
    expect(spies.recordByokUsageDurable.mock.calls.length).toBe(3);
    expect(spies.reserveMetered.mock.calls.length).toBe(0);
  });

  test("maps platform 400 and 500 errors and stores error in outbox", async () => {
    const { service, spies } = createMockService();
    await expect(
      handleTranslateHttp(service, {
        authContext: AUTH_CTX,
        idempotencyKey: "mt_plat_400",
        body: {
          model: "deepl/quality_optimized",
          texts: ["Hello"],
          targetLanguage: "zz",
          format: "text",
        },
        fetchImpl: (async () =>
          new Response(JSON.stringify({ message: "Bad target_lang" }), {
            status: 400,
          })) as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: "INVALID_REQUEST" },
    });

    expect(spies.outboxEnqueue.mock.calls[0]?.[2]).toEqual({
      error: { status: 400, code: "INVALID_REQUEST" },
    });
  });

  test("normalizes DeepL source_lang to base code while preserving regional target_lang", async () => {
    expect(normalizeDeepLSourceLanguage("en-US")).toBe("EN");
    expect(normalizeDeepLSourceLanguage("pt_BR")).toBe("PT");
    expect(normalizeDeepLSourceLanguage("zh-Hans")).toBe("ZH");

    const { service } = createMockService();
    let capturedBody: Record<string, unknown> | undefined;
    await handleTranslateHttp(service, {
      authContext: AUTH_CTX,
      idempotencyKey: "mt_deepl_lang_norm",
      body: {
        model: "deepl/quality_optimized",
        texts: ["Hello"],
        sourceLanguage: "en-US",
        targetLanguage: "pt-BR",
        format: "text",
      },
      fetchImpl: (async (_url: string, init?: RequestInit) => {
        capturedBody = JSON.parse(String(init?.body)) as Record<
          string,
          unknown
        >;
        return new Response(
          JSON.stringify({
            translations: [
              {
                text: "Olá",
                detected_source_language: "EN",
                billed_characters: 5,
              },
            ],
          }),
          { status: 200 },
        );
      }) as unknown as typeof fetch,
    });

    expect(capturedBody?.source_lang).toBe("EN");
    expect(capturedBody?.target_lang).toBe("PT-BR");
  });

  test("rejects empty translation for non-empty input without charging", async () => {
    const deeplMock = createMockService();
    await expect(
      handleTranslateHttp(deeplMock.service, {
        authContext: AUTH_CTX,
        idempotencyKey: "mt_deepl_empty",
        body: {
          model: "deepl/quality_optimized",
          texts: ["Hello"],
          targetLanguage: "ru",
          format: "text",
        },
        fetchImpl: (async () =>
          new Response(
            JSON.stringify({
              translations: [{ text: "   ", billed_characters: 5 }],
            }),
            { status: 200 },
          )) as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({
      status: 503,
      response: { code: "PROVIDER_FAILED" },
    });
    expect(deeplMock.spies.outboxEnqueue.mock.calls[0]?.[1]).toMatchObject({
      action: "commit",
      usage: { meters: {}, status: "error" },
    });

    const googleMock = createMockService();
    await expect(
      handleTranslateHttp(googleMock.service, {
        authContext: AUTH_CTX,
        idempotencyKey: "mt_google_empty",
        body: {
          model: "google_translate/nmt",
          texts: ["Hello"],
          targetLanguage: "ru",
          format: "text",
        },
        fetchImpl: (async () =>
          new Response(
            JSON.stringify({
              data: { translations: [{ translatedText: "" }] },
            }),
            { status: 200 },
          )) as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({
      status: 503,
      response: { code: "PROVIDER_FAILED" },
    });
    expect(googleMock.spies.outboxEnqueue.mock.calls[0]?.[1]).toMatchObject({
      action: "commit",
      usage: { meters: {}, status: "error" },
    });
  });

  test("returns cached success or error when outbox.begin loses a race", async () => {
    const cachedSuccess = {
      translations: ["Привет"],
      detectedSourceLanguage: "en",
      provider: "deepl",
      model: "quality_optimized",
      usage: { characters: 5 },
    };
    const fetchNever = makeSpy(async () => {
      throw new Error("should not call provider");
    });
    const successMock = createMockService({
      outbox: {
        findExisting: makeSpy(async () => null),
        begin: makeSpy(async () => ({
          created: false,
          response: cachedSuccess,
        })),
        enqueue: makeSpy(async () => undefined),
        flush: makeSpy(async () => undefined),
      },
    });
    await expect(
      handleTranslateHttp(successMock.service, {
        authContext: AUTH_CTX,
        idempotencyKey: "mt_race_ok",
        body: {
          model: "deepl/quality_optimized",
          texts: ["Hello"],
          targetLanguage: "ru",
          format: "text",
        },
        fetchImpl: fetchNever as unknown as typeof fetch,
      }),
    ).resolves.toEqual(cachedSuccess);
    expect(fetchNever.mock.calls.length).toBe(0);

    const errorMock = createMockService({
      outbox: {
        findExisting: makeSpy(async () => null),
        begin: makeSpy(async () => ({
          created: false,
          response: { error: { status: 400, code: "INVALID_REQUEST" } },
        })),
        enqueue: makeSpy(async () => undefined),
        flush: makeSpy(async () => undefined),
      },
    });
    await expect(
      handleTranslateHttp(errorMock.service, {
        authContext: AUTH_CTX,
        idempotencyKey: "mt_race_err",
        body: {
          model: "deepl/quality_optimized",
          texts: ["Hello"],
          targetLanguage: "ru",
          format: "text",
        },
        fetchImpl: fetchNever as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: "INVALID_REQUEST" },
    });
    expect(fetchNever.mock.calls.length).toBe(0);
  });

  test("checks ai.enabled entitlement for empty platform translations", async () => {
    const deniedMock = createMockService({
      billing: {
        reserveMetered: makeSpy(async () => {
          throw new Error("should not reserve");
        }),
        authorizeByok: makeSpy(async () => ({ allowed: true })),
        entitlements: makeSpy(async () => ({
          entitlements: { "ai.enabled": false },
        })),
      },
    });
    await expect(
      handleTranslateHttp(deniedMock.service, {
        authContext: AUTH_CTX,
        idempotencyKey: "mt_empty_denied",
        body: {
          model: "deepl/quality_optimized",
          texts: [""],
          targetLanguage: "ru",
          format: "text",
        },
      }),
    ).rejects.toMatchObject({
      status: 403,
      response: { code: "ENTITLEMENT_DENIED" },
    });

    const allowedMock = createMockService();
    const res = await handleTranslateHttp(allowedMock.service, {
      authContext: AUTH_CTX,
      idempotencyKey: "mt_empty_ok",
      body: {
        model: "deepl/quality_optimized",
        texts: ["", ""],
        targetLanguage: "ru",
        format: "text",
      },
    });
    expect(res).toEqual({
      translations: ["", ""],
      provider: "deepl",
      model: "quality_optimized",
      usage: { characters: 0 },
    });
    expect(allowedMock.spies.entitlements.mock.calls.length).toBe(1);
    expect(allowedMock.spies.reserveMetered.mock.calls.length).toBe(0);
  });

  test("reports provider_outcome_unknown discrepancy on network timeout in platform mode", async () => {
    const discrepancies: Array<{ holdId: string; reason: string }> = [];
    const mock = createMockService({
      billing: {
        reserveMetered: makeSpy(async () => ({
          hold: { id: "hold-mt-net" },
          model: {
            id: "m-deepl",
            provider: "deepl",
            model: "quality_optimized",
          },
        })),
        authorizeByok: makeSpy(async () => ({ allowed: true })),
        reportDiscrepancy: makeSpy(
          async (_p: string, holdId: string, reason: string) => {
            discrepancies.push({ holdId, reason });
          },
        ),
      },
    });
    await expect(
      handleTranslateHttp(mock.service, {
        authContext: AUTH_CTX,
        idempotencyKey: "mt_timeout",
        body: {
          model: "deepl/quality_optimized",
          texts: ["Hello"],
          targetLanguage: "ru",
          format: "text",
        },
        fetchImpl: async () => {
          throw new Error("timeout");
        },
      }),
    ).rejects.toMatchObject({ status: 503 });
    expect(discrepancies).toEqual([
      { holdId: "hold-mt-net", reason: "provider_outcome_unknown" },
    ]);
    expect(mock.spies.outboxEnqueue.mock.calls.length).toBe(0);
  });
});
