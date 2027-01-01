import { createServer } from "node:http";
import { HttpException } from "@nestjs/common";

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
import WebSocket, { WebSocketServer } from "ws";
import {
  AI_PROVIDER_REGISTRY,
  isGatewayModelExecutable,
} from "../../packages/contracts/src/index.js";
import { modelCost } from "../../apps/api/src/metering.js";
import {
  buildDeepgramUpstreamUrl,
  estimatePcmDurationSeconds,
  extractDeepgramApiKey,
  handleDeepgramBatchHttp,
  handleDeepgramLiveUpgrade,
  parseDeepgramMetadata,
  writeWsHttpError,
} from "../../apps/gateway/src/stt-deepgram.js";
import {
  extractGoogleLiveApiKey,
  GEMINI_AUDIO_TOKENS_PER_SECOND,
  GeminiLiveUsageTracker,
  handleGeminiLiveUpgrade,
} from "../../apps/gateway/src/live-google.js";
import type { GatewayService as GatewayServiceType } from "../../apps/gateway/src/module.js";

process.env.DATABASE_URL ??=
  "postgresql://billing:billing@localhost:5433/billing";
process.env.REDIS_HOST ??= "localhost";
process.env.REDIS_PORT ??= "6380";
process.env.GATEWAY_PORT ??= "3011";
process.env.BILLING_API_URL ??= "http://billing.local";

const { GatewayService } = await import("../../apps/gateway/src/module.js");

const ACCOUNT_ID = "0193a000-0000-7000-8000-000000000002";
const PRODUCT_ID = "0193a000-0000-7000-8000-000000000001";
const TEST_AUTH_CTX = {
  mode: "s2s" as const,
  productId: PRODUCT_ID,
  productCode: "tyco",
  principalKey: "s2s:test",
};
const FEATURE_ID = "0193a000-0000-7000-8000-000000000007";
const DG_MODEL_ID = "0193a000-0000-7000-8000-000000000201";
const GEMINI_MODEL_ID = "0193a000-0000-7000-8000-000000000202";
const LLM_MODEL_ID = "0193a000-0000-7000-8000-000000000203";

function createMockService(overrides: Partial<Record<string, unknown>> = {}) {
  const outboxBegin = makeSpy(async () => ({
    created: true,
    response: null,
  }));
  const outboxEnqueue = makeSpy(async () => undefined);
  const outboxFlush = makeSpy(async () => undefined);
  const outboxHeartbeat = makeSpy(async () => undefined);
  const reserveMetered = makeSpy(async () => ({
    hold: { id: "0193a000-0000-7000-8000-000000000999" },
    model: { id: DG_MODEL_ID, provider: "deepgram", model: "nova-3" },
  }));
  const authorizeByok = makeSpy(async () => ({
    allowed: true,
  }));
  const extendHold = makeSpy(async () => undefined);
  const recordByokUsageDurable = makeSpy(async () => undefined);
  const resolveAccountId = makeSpy(() => ACCOUNT_ID);
  const resolveSttTarget = makeSpy(
    async (_apiKey: string, provider: string) => {
      if (provider === "google") {
        return {
          accountId: ACCOUNT_ID,
          featureId: FEATURE_ID,
          modelId: GEMINI_MODEL_ID,
          model: {
            id: GEMINI_MODEL_ID,
            provider: "google",
            model: "gemini-3.5-transcribe-live",
            variant: "standard",
            kind: "stt",
          },
        };
      }
      return {
        accountId: ACCOUNT_ID,
        featureId: FEATURE_ID,
        modelId: DG_MODEL_ID,
        model: {
          id: DG_MODEL_ID,
          provider: "deepgram",
          model: "nova-3",
          variant: "standard",
          kind: "stt",
        },
      };
    },
  );
  const resolveExecutionContext = makeSpy(async () => ({
    mode: "platform",
    keys: { deepgram: "dg-secret", google: "goog-secret" },
    configs: {},
  }));

  const service = {
    auth: {
      authenticate: makeSpy(async () => TEST_AUTH_CTX),
    },
    wsTickets: {
      consume: makeSpy(async () => ({
        ...TEST_AUTH_CTX,
        mode: "ws_ticket" as const,
        accountId: ACCOUNT_ID,
      })),
    },
    billing: {
      reserveMetered,
      authorizeByok,
      extendHold,
    },
    outbox: {
      findExisting: makeSpy(async () => null),
      begin: outboxBegin,
      enqueue: outboxEnqueue,
      flush: outboxFlush,
      heartbeat: outboxHeartbeat,
    },
    rethrowBilling: (err: unknown) => {
      throw err;
    },
    resolveAccountId,
    resolveSttTarget,
    resolveExecutionContext,
    recordByokUsageDurable,
    ...overrides,
  } as unknown as GatewayServiceType;

  return {
    service,
    mocks: {
      outboxBegin,
      outboxEnqueue,
      outboxFlush,
      outboxHeartbeat,
      reserveMetered,
      authorizeByok,
      extendHold,
      recordByokUsageDurable,
      resolveSttTarget,
      resolveExecutionContext,
    },
  };
}

async function startHttpWsServer(
  onUpgrade: Parameters<ReturnType<typeof createServer>["on"]>[1],
): Promise<{ port: number; close: () => Promise<void> }> {
  const server = createServer();
  server.on("upgrade", onUpgrade);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    port,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  };
}

async function waitFor<T>(
  fn: () => T | undefined,
  timeoutMs = 3000,
): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = fn();
    if (val !== undefined) return val;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error("Timed out waiting for condition");
}

describe("STT & Gemini Live contracts and metering", () => {
  test("AI_PROVIDER_REGISTRY marks deepgram stt and google llm+stt as gateway executable", () => {
    expect(
      AI_PROVIDER_REGISTRY.deepgram?.operations["speech.realtime"]?.variants,
    ).toContain("standard");
    expect(AI_PROVIDER_REGISTRY.google?.kinds).toContain("stt");
    expect(
      AI_PROVIDER_REGISTRY.google?.operations["speech.realtime"]?.variants,
    ).toContain("standard");
    expect(
      isGatewayModelExecutable({
        provider: "deepgram",
        kind: "stt",
        variant: "standard",
      }),
    ).toBe(true);
    expect(
      isGatewayModelExecutable({
        provider: "google",
        kind: "stt",
        variant: "standard",
      }),
    ).toBe(true);
    expect(
      isGatewayModelExecutable({
        provider: "google",
        kind: "llm",
        variant: "standard",
      }),
    ).toBe(true);
  });

  test("modelCost prices audio_input_tokens explicitly and falls back to input_tokens", () => {
    const explicitCost = modelCost(
      [
        {
          meter: "audio_input_tokens",
          unitNanos: 3_000_000_000n,
          per: 1_000_000n,
          minBillableUnits: null,
          tier: null,
        },
        {
          meter: "output_tokens",
          unitNanos: 2_500_000_000n,
          per: 1_000_000n,
          minBillableUnits: null,
          tier: null,
        },
      ],
      { audio_input_tokens: "1000", output_tokens: "200" },
    );
    expect(explicitCost).toBe(3_500_000n);

    const fallbackCost = modelCost(
      [
        {
          meter: "input_tokens",
          unitNanos: 1_000_000_000n,
          per: 1_000_000n,
          minBillableUnits: null,
          tier: null,
        },
      ],
      { audio_input_tokens: "500" },
    );
    expect(fallbackCost).toBe(500_000n);

    const audioSecCost = modelCost(
      [
        {
          meter: "audio_seconds",
          unitNanos: 128_334n,
          per: 1n,
          minBillableUnits: null,
          tier: null,
        },
      ],
      { audio_seconds: "60" },
    );
    expect(audioSecCost).toBe(7_700_040n);
  });

  test("listModels filters by kind with llm default and includes kind field", async () => {
    const fakeService = Object.create(GatewayService.prototype) as {
      getCatalog: () => Promise<unknown>;
      credentialCache: { getPlatformCredentials: () => Promise<unknown> };
      envProviderKeys: () => Record<string, string | undefined>;
      listModels: (
        apiKey: string,
        kind?: "llm" | "stt" | "all",
      ) => Promise<{
        data: Array<{ id: string; kind: string; configured: boolean }>;
      }>;
    };
    fakeService.getCatalog = async () => ({
      models: [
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
          canUseTools: true,
          supportsReasoning: true,
        },
        {
          id: DG_MODEL_ID,
          provider: "deepgram",
          model: "nova-3",
          variant: "standard",
          kind: "stt",
          status: "active",
          hasActivePrice: true,
          displayName: "Deepgram Nova-3",
          canUseImages: false,
          canUseTools: false,
          supportsReasoning: false,
        },
        {
          id: GEMINI_MODEL_ID,
          provider: "google",
          model: "gemini-3.5-transcribe-live",
          variant: "standard",
          kind: "stt",
          status: "active",
          hasActivePrice: true,
          displayName: "Gemini 3.5 Transcribe Live",
          canUseImages: false,
          canUseTools: false,
          supportsReasoning: false,
        },
      ],
      features: [],
    });
    fakeService.credentialCache = {
      getPlatformCredentials: async () => ({
        keys: { google: "g-key", deepgram: "d-key" },
        configs: {},
      }),
    };
    fakeService.envProviderKeys = () => ({});

    const llmOnly = await fakeService.listModels("api-key");
    expect(llmOnly.data).toHaveLength(1);
    expect(llmOnly.data[0]?.id).toBe("google/gemini-2.5-flash");
    expect(llmOnly.data[0]?.kind).toBe("llm");

    const sttOnly = await fakeService.listModels("api-key", "stt");
    expect(sttOnly.data).toHaveLength(2);
    expect(sttOnly.data.map((m) => m.id)).toEqual([
      "deepgram/nova-3",
      "google/gemini-3.5-transcribe-live",
    ]);
    expect(sttOnly.data.every((m) => m.kind === "stt")).toBe(true);

    const all = await fakeService.listModels("api-key", "all");
    expect(all.data).toHaveLength(3);
  });
});

describe("Deepgram helpers & batch HTTP", () => {
  test("buildDeepgramUpstreamUrl filters safe params and overrides model", () => {
    const params = new URLSearchParams({
      model: "evil",
      language: "ru",
      encoding: "linear16",
      sample_rate: "16000",
      token: "should-not-forward",
      keyterm: "TyCo",
    });
    const wsUrl = buildDeepgramUpstreamUrl("ws", params, "nova-3");
    expect(wsUrl).toContain("wss://api.deepgram.com/v1/listen?");
    expect(wsUrl).toContain("model=nova-3");
    expect(wsUrl).toContain("language=ru");
    expect(wsUrl).toContain("keyterm=TyCo");
    expect(wsUrl).not.toContain("token=");
  });

  test("estimatePcmDurationSeconds and parseDeepgramMetadata", () => {
    expect(estimatePcmDurationSeconds(64000, 16000, 1, "linear16")).toBe(2);
    expect(estimatePcmDurationSeconds(16001, 16000, 1, "linear16")).toBe(1);
    expect(estimatePcmDurationSeconds(16000, 8000, 1, "mulaw")).toBe(2);
    expect(
      parseDeepgramMetadata(
        JSON.stringify({
          type: "Metadata",
          duration: 12.34,
          request_id: "req-1",
        }),
      ),
    ).toEqual({ duration: 12.34, requestId: "req-1" });
    expect(
      parseDeepgramMetadata(JSON.stringify({ type: "Results" })),
    ).toBeNull();
  });

  test("handleDeepgramBatchHttp commits audio_seconds for binary audio and JSON url", async () => {
    const { service, mocks } = createMockService();
    const fetchMock = async () =>
      new Response(
        JSON.stringify({
          metadata: { duration: 4.2, request_id: "dg-batch-1" },
          results: { channels: [{ alternatives: [{ transcript: "hi" }] }] },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );

    const res = await handleDeepgramBatchHttp(service, {
      authContext: TEST_AUTH_CTX,
      idempotencyKey: "batch_1",
      query: { model: "nova-3", language: "en" },
      contentType: "audio/wav",
      body: Buffer.from("RIFF...."),
      accountId: ACCOUNT_ID,
      fetchImpl: fetchMock,
    });

    expect(res).toMatchObject({ metadata: { request_id: "dg-batch-1" } });
    expect(mocks.reserveMetered.mock.calls).toHaveLength(1);
    expect(mocks.outboxEnqueue.mock.calls[0]?.[0]).toBe("batch_1");
    expect(mocks.outboxEnqueue.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({
        action: "commit",
        usage: expect.objectContaining({
          meters: { audio_seconds: "5" },
          status: "ok",
        }),
      }),
    );

    const { service: byokService, mocks: byokMocks } = createMockService({
      resolveExecutionContext: async () => ({
        mode: "byok",
        keys: { deepgram: "user-dg-key" },
        configs: {},
      }),
    });
    await handleDeepgramBatchHttp(byokService, {
      authContext: TEST_AUTH_CTX,
      idempotencyKey: "batch_2",
      query: { model: "nova-3" },
      contentType: "application/json",
      body: { url: "https://example.com/a.mp3" },
      accountId: ACCOUNT_ID,
      byokMode: "byok",
      fetchImpl: fetchMock,
    });
    expect(byokMocks.authorizeByok.mock.calls).toHaveLength(1);
    expect(byokMocks.recordByokUsageDurable.mock.calls[0]?.[0]).toEqual(
      TEST_AUTH_CTX,
    );
    expect(byokMocks.recordByokUsageDurable.mock.calls[0]?.[1]).toBe("batch_2");
    expect(byokMocks.recordByokUsageDurable.mock.calls[0]?.[2]).toEqual(
      expect.objectContaining({
        meters: { audio_seconds: "5" },
        status: "ok",
      }),
    );
  });
});

describe("Deepgram Live WebSocket proxy", () => {
  test("proxies binary audio and commits Metadata.duration", async () => {
    const mockDgWss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise<void>((r) => mockDgWss.once("listening", r));
    const dgAddr = mockDgWss.address();
    const dgPort = typeof dgAddr === "object" && dgAddr ? dgAddr.port : 0;

    let seenAuth: string | undefined;
    mockDgWss.on("connection", (ws, req) => {
      seenAuth = req.headers.authorization;
      ws.on("message", (data, isBinary) => {
        if (!isBinary && data.toString().includes("CloseStream")) {
          ws.send(
            JSON.stringify({
              type: "Metadata",
              duration: 3.1,
              request_id: "dg-live-1",
            }),
          );
          ws.close(1000);
        }
      });
    });

    const { service, mocks } = createMockService();
    const gwWss = new WebSocketServer({ noServer: true });
    const gw = await startHttpWsServer((req, socket, head) => {
      void handleDeepgramLiveUpgrade(req, socket, head, service, gwWss, {
        upstreamBaseUrl: `ws://127.0.0.1:${dgPort}`,
      });
    });

    try {
      const client = new WebSocket(
        `ws://127.0.0.1:${gw.port}/api/v1/stt/deepgram/v1/listen?model=nova-3&encoding=linear16&sample_rate=16000&channels=1`,
        {
          headers: {
            Authorization: "Bearer gw-key",
            "X-Billing-Account-Id": ACCOUNT_ID,
          },
        },
      );
      await new Promise<void>((r, rej) => {
        client.once("open", () => r());
        client.once("error", rej);
      });
      client.send(Buffer.alloc(32000));
      const metaPromise = new Promise<string>((r) => {
        client.once("message", (data) => r(data.toString()));
      });
      client.send(JSON.stringify({ type: "CloseStream" }));
      const meta = await metaPromise;
      expect(JSON.parse(meta).type).toBe("Metadata");
      expect(seenAuth).toBe("Token dg-secret");

      await waitFor(() =>
        mocks.outboxEnqueue.mock.calls.length > 0 ? true : undefined,
      );
      expect(mocks.outboxEnqueue.mock.calls[0]?.[1]).toEqual(
        expect.objectContaining({
          action: "commit",
          usage: expect.objectContaining({
            meters: { audio_seconds: "4" },
            status: "ok",
          }),
        }),
      );
    } finally {
      gwWss.close();
      await gw.close();
      mockDgWss.close();
    }
  });

  test("falls back to PCM bytes on abrupt disconnect and rejects 402 pre-upgrade", async () => {
    const mockDgWss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise<void>((r) => mockDgWss.once("listening", r));
    const dgAddr = mockDgWss.address();
    const dgPort = typeof dgAddr === "object" && dgAddr ? dgAddr.port : 0;
    mockDgWss.on("connection", () => {
      // Never send Metadata
    });

    const { service, mocks } = createMockService();
    const gwWss = new WebSocketServer({ noServer: true });
    const gw = await startHttpWsServer((req, socket, head) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (url.searchParams.get("deny") === "1") {
        writeWsHttpError(socket, 402, "INSUFFICIENT_CREDITS");
        return;
      }
      void handleDeepgramLiveUpgrade(req, socket, head, service, gwWss, {
        upstreamBaseUrl: `ws://127.0.0.1:${dgPort}`,
      });
    });

    try {
      const deniedStatus = await new Promise<number>((resolve) => {
        const ws = new WebSocket(
          `ws://127.0.0.1:${gw.port}/api/v1/stt/deepgram/v1/listen?deny=1`,
          { headers: { Authorization: "Bearer gw-key" } },
        );
        ws.on("unexpected-response", (_req, res) => {
          resolve(res.statusCode ?? 0);
        });
      });
      expect(deniedStatus).toBe(402);

      const client = new WebSocket(
        `ws://127.0.0.1:${gw.port}/api/v1/stt/deepgram/v1/listen?model=nova-3&encoding=linear16&sample_rate=16000&channels=1`,
        {
          headers: {
            Authorization: "Bearer gw-key",
            "X-Billing-Account-Id": ACCOUNT_ID,
          },
        },
      );
      await new Promise<void>((r, rej) => {
        client.once("open", () => r());
        client.once("error", rej);
      });
      client.send(Buffer.alloc(64000)); // 2 seconds of 16kHz PCM16 mono
      client.close(1000);

      await waitFor(() =>
        mocks.outboxEnqueue.mock.calls.length > 0 ? true : undefined,
      );
      expect(mocks.outboxEnqueue.mock.calls[0]?.[1]).toEqual(
        expect.objectContaining({
          action: "commit",
          usage: expect.objectContaining({
            meters: { audio_seconds: "2" },
          }),
        }),
      );
    } finally {
      gwWss.close();
      await gw.close();
      mockDgWss.close();
    }
  });
});

describe("Gemini Live UsageTracker & WebSocket proxy", () => {
  test("tracks cumulative usageMetadata and per-turn resets", () => {
    const tracker = new GeminiLiveUsageTracker();
    tracker.recordServerMessage(
      JSON.stringify({
        usageMetadata: {
          promptTokenCount: 120,
          responseTokenCount: 20,
          totalTokenCount: 140,
          promptTokensDetails: [
            { modality: "AUDIO", tokenCount: 100 },
            { modality: "TEXT", tokenCount: 20 },
          ],
        },
      }),
    );
    tracker.recordServerMessage(
      JSON.stringify({
        usageMetadata: {
          promptTokenCount: 220,
          responseTokenCount: 45,
          totalTokenCount: 265,
          promptTokensDetails: [
            { modality: "AUDIO", tokenCount: 180 },
            { modality: "TEXT", tokenCount: 40 },
          ],
        },
      }),
    );
    expect(tracker.toMeteredUsage("ok").meters).toEqual({
      audio_input_tokens: "180",
      input_tokens: "40",
      output_tokens: "45",
    });

    // Simulate turn reset (smaller totalTokenCount)
    tracker.recordServerMessage(
      JSON.stringify({
        usageMetadata: {
          promptTokenCount: 50,
          responseTokenCount: 10,
          totalTokenCount: 60,
          promptTokensDetails: [{ modality: "AUDIO", tokenCount: 50 }],
        },
      }),
    );
    expect(tracker.toMeteredUsage("ok").meters).toEqual({
      audio_input_tokens: "230",
      input_tokens: "40",
      output_tokens: "55",
    });
  });

  test("falls back to audio duration at 32 tokens/sec when usageMetadata is absent", () => {
    const tracker = new GeminiLiveUsageTracker();
    const oneSecondPcm = Buffer.alloc(32000).toString("base64");
    tracker.recordClientMessage(
      JSON.stringify({
        realtimeInput: {
          audio: { mimeType: "audio/pcm;rate=16000", data: oneSecondPcm },
        },
      }),
    );
    const usage = tracker.toMeteredUsage("partial");
    expect(usage.meters).toEqual({
      audio_input_tokens: String(GEMINI_AUDIO_TOKENS_PER_SECOND),
    });
  });

  test("proxies setup.model post-upgrade and commits usageMetadata (and handles 402 pre-upgrade)", async () => {
    const mockGoogleWss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise<void>((r) => mockGoogleWss.once("listening", r));
    const gAddr = mockGoogleWss.address();
    const gPort = typeof gAddr === "object" && gAddr ? gAddr.port : 0;

    let seenHeader: string | undefined;
    let seenModel: string | undefined;
    mockGoogleWss.on("connection", (ws, req) => {
      seenHeader = req.headers["x-goog-api-key"] as string | undefined;
      ws.on("message", (data) => {
        const msg = JSON.parse(data.toString()) as {
          setup?: { model?: string };
          realtimeInput?: unknown;
        };
        if (msg.setup) {
          seenModel = msg.setup.model;
          ws.send(JSON.stringify({ setupComplete: {} }));
        }
        if (msg.realtimeInput) {
          ws.send(
            JSON.stringify({
              serverContent: { turnComplete: true },
              usageMetadata: {
                promptTokenCount: 150,
                responseTokenCount: 25,
                totalTokenCount: 175,
                promptTokensDetails: [
                  { modality: "AUDIO", tokenCount: 120 },
                  { modality: "TEXT", tokenCount: 30 },
                ],
              },
            }),
          );
        }
      });
    });

    const { service, mocks } = createMockService();
    const gwWss = new WebSocketServer({ noServer: true });
    const gw = await startHttpWsServer((req, socket, head) => {
      void handleGeminiLiveUpgrade(req, socket, head, service, gwWss, {
        upstreamUrl: `ws://127.0.0.1:${gPort}`,
      });
    });

    try {
      const client = new WebSocket(
        `ws://127.0.0.1:${gw.port}/api/v1/live/google`,
        {
          headers: {
            Authorization: "Bearer gw-key",
            "X-Billing-Account-Id": ACCOUNT_ID,
          },
        },
      );
      await new Promise<void>((r, rej) => {
        client.once("open", () => r());
        client.once("error", rej);
      });

      const messages: string[] = [];
      client.on("message", (data) => messages.push(data.toString()));
      client.send(
        JSON.stringify({
          setup: { model: "models/gemini-3.5-transcribe-live" },
        }),
      );
      await waitFor(() =>
        messages.some((m) => m.includes("setupComplete")) ? true : undefined,
      );
      expect(seenHeader).toBe("goog-secret");
      expect(seenModel).toBe("models/gemini-3.5-transcribe-live");

      client.send(
        JSON.stringify({
          realtimeInput: {
            audio: {
              mimeType: "audio/pcm;rate=16000",
              data: Buffer.alloc(16000).toString("base64"),
            },
          },
        }),
      );
      await waitFor(() =>
        messages.some((m) => m.includes("turnComplete")) ? true : undefined,
      );
      client.close(1000);

      await waitFor(() =>
        mocks.outboxEnqueue.mock.calls.length > 0 ? true : undefined,
      );
      expect(mocks.outboxEnqueue.mock.calls[0]?.[1]).toEqual(
        expect.objectContaining({
          action: "commit",
          usage: expect.objectContaining({
            meters: {
              audio_input_tokens: "120",
              input_tokens: "30",
              output_tokens: "25",
            },
            status: "ok",
          }),
        }),
      );
    } finally {
      gwWss.close();
      await gw.close();
      mockGoogleWss.close();
    }
  });

  test("rejects Gemini Live pre-upgrade when ?model= reserve returns 402", async () => {
    const { service } = createMockService({
      billing: {
        reserveMetered: async () => {
          throw new HttpException({ code: "INSUFFICIENT_CREDITS" }, 402);
        },
        authorizeByok: async () => ({ allowed: true }),
        extendHold: async () => undefined,
      },
    });
    const gwWss = new WebSocketServer({ noServer: true });
    const gw = await startHttpWsServer((req, socket, head) => {
      void handleGeminiLiveUpgrade(req, socket, head, service, gwWss);
    });

    try {
      const status = await new Promise<number>((resolve) => {
        const ws = new WebSocket(
          `ws://127.0.0.1:${gw.port}/api/v1/stt/gemini-live?model=gemini-3.5-transcribe-live`,
          {
            headers: {
              Authorization: "Bearer gw-key",
              "X-Billing-Account-Id": ACCOUNT_ID,
            },
          },
        );
        ws.on("unexpected-response", (_req, res) => {
          resolve(res.statusCode ?? 0);
        });
      });
      expect(status).toBe(402);
    } finally {
      gwWss.close();
      await gw.close();
    }
  });

  test("parses usageMetadata from binary WebSocket frames and supports candidatesTokenCount", async () => {
    const mockGoogleWss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise<void>((r) => mockGoogleWss.once("listening", r));
    const gAddr = mockGoogleWss.address();
    const gPort = typeof gAddr === "object" && gAddr ? gAddr.port : 0;

    mockGoogleWss.on("connection", (ws) => {
      ws.on("message", (data) => {
        const msg = JSON.parse(data.toString()) as {
          setup?: { model?: string };
          realtimeInput?: unknown;
        };
        if (msg.setup) {
          ws.send(Buffer.from(JSON.stringify({ setupComplete: {} })), {
            binary: true,
          });
        }
        if (msg.realtimeInput) {
          ws.send(
            Buffer.from(
              JSON.stringify({
                serverContent: { turnComplete: true },
                usageMetadata: {
                  promptTokenCount: 200,
                  candidatesTokenCount: 40,
                  totalTokenCount: 240,
                  promptTokensDetails: [{ modality: "AUDIO", tokenCount: 160 }],
                },
              }),
            ),
            { binary: true },
          );
        }
      });
    });

    const { service, mocks } = createMockService();
    const gwWss = new WebSocketServer({ noServer: true });
    const gw = await startHttpWsServer((req, socket, head) => {
      void handleGeminiLiveUpgrade(req, socket, head, service, gwWss, {
        upstreamUrl: `ws://127.0.0.1:${gPort}`,
      });
    });

    try {
      const client = new WebSocket(
        `ws://127.0.0.1:${gw.port}/api/v1/live/google`,
        {
          headers: {
            "x-goog-api-key": "gw-key",
            "X-Billing-Account-Id": ACCOUNT_ID,
          },
        },
      );
      await new Promise<void>((r, rej) => {
        client.once("open", () => r());
        client.once("error", rej);
      });

      const messages: string[] = [];
      client.on("message", (data) => messages.push(data.toString()));
      client.send(
        JSON.stringify({
          setup: { model: "models/gemini-3.5-transcribe-live" },
        }),
      );
      await waitFor(() =>
        messages.some((m) => m.includes("setupComplete")) ? true : undefined,
      );
      client.send(
        JSON.stringify({
          realtimeInput: {
            audio: {
              mimeType: "audio/pcm;rate=16000",
              data: Buffer.alloc(16000).toString("base64"),
            },
          },
        }),
      );
      await waitFor(() =>
        messages.some((m) => m.includes("turnComplete")) ? true : undefined,
      );
      client.close(1000);

      await waitFor(() =>
        mocks.outboxEnqueue.mock.calls.length > 0 ? true : undefined,
      );
      expect(mocks.outboxEnqueue.mock.calls[0]?.[1]).toEqual(
        expect.objectContaining({
          action: "commit",
          usage: expect.objectContaining({
            meters: {
              audio_input_tokens: "160",
              input_tokens: "40",
              output_tokens: "40",
            },
            status: "ok",
          }),
        }),
      );
    } finally {
      gwWss.close();
      await gw.close();
      mockGoogleWss.close();
    }
  });

  test("extractGoogleLiveApiKey and extractDeepgramApiKey accept expected headers", () => {
    expect(extractGoogleLiveApiKey({ authorization: "Bearer abc" })).toBe(
      "abc",
    );
    expect(extractGoogleLiveApiKey({ "x-goog-api-key": "goog-gw-key" })).toBe(
      "goog-gw-key",
    );
    expect(() =>
      extractGoogleLiveApiKey({ authorization: "Token wrong" }),
    ).toThrow();
    expect(() => extractGoogleLiveApiKey({})).toThrow();

    expect(extractDeepgramApiKey("Bearer dg-gw")).toBe("dg-gw");
    expect(extractDeepgramApiKey("Token dg-gw")).toBe("dg-gw");
    expect(extractDeepgramApiKey("token dg-gw")).toBe("dg-gw");
    expect(() => extractDeepgramApiKey("Basic abc")).toThrow();
    expect(() => extractDeepgramApiKey(undefined)).toThrow();
  });

  test("GeminiLiveUsageTracker detects per-component turn reset and exposes toExtendMeters", () => {
    const tracker = new GeminiLiveUsageTracker();
    tracker.recordServerMessage(
      JSON.stringify({
        usageMetadata: {
          promptTokenCount: 100,
          responseTokenCount: 20,
          totalTokenCount: 120,
          promptTokensDetails: [{ modality: "AUDIO", tokenCount: 80 }],
        },
      }),
    );
    // Larger totalTokenCount (130 >= 120) but audioInputTokens dropped (60 < 80): turn reset
    tracker.recordServerMessage(
      JSON.stringify({
        usageMetadata: {
          promptTokenCount: 110,
          candidatesTokenCount: 20,
          totalTokenCount: 130,
          promptTokensDetails: [{ modality: "AUDIO", tokenCount: 60 }],
        },
      }),
    );
    expect(tracker.toMeteredUsage("ok").meters).toEqual({
      audio_input_tokens: "140",
      input_tokens: "70",
      output_tokens: "40",
    });
    expect(tracker.toExtendMeters(3840, 512)).toEqual({
      audio_input_tokens: String(140 + 3840),
      output_tokens: String(40 + 512),
      input_tokens: "70",
    });
  });

  test("releases hold and skips upstream when Gemini Live client disconnects during prepareBilling", async () => {
    let upstreamConnected = false;
    const mockGoogleWss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise<void>((r) => mockGoogleWss.once("listening", r));
    const gAddr = mockGoogleWss.address();
    const gPort = typeof gAddr === "object" && gAddr ? gAddr.port : 0;
    mockGoogleWss.on("connection", () => {
      upstreamConnected = true;
    });

    let resolveReserve!: (val: unknown) => void;
    const reserveMetered = makeSpy(
      () =>
        new Promise((resolve) => {
          resolveReserve = resolve;
        }),
    );
    const { service, mocks } = createMockService({
      billing: {
        reserveMetered,
        authorizeByok: makeSpy(async () => ({ allowed: true })),
        extendHold: makeSpy(async () => undefined),
      },
    });
    const gwWss = new WebSocketServer({ noServer: true });
    const gw = await startHttpWsServer((req, socket, head) => {
      void handleGeminiLiveUpgrade(req, socket, head, service, gwWss, {
        upstreamUrl: `ws://127.0.0.1:${gPort}`,
      });
    });

    try {
      const client = new WebSocket(
        `ws://127.0.0.1:${gw.port}/api/v1/live/google`,
        {
          headers: {
            Authorization: "Bearer gw-key",
            "X-Billing-Account-Id": ACCOUNT_ID,
          },
        },
      );
      await new Promise<void>((r, rej) => {
        client.once("open", () => r());
        client.once("error", rej);
      });
      client.send(
        JSON.stringify({
          setup: { model: "models/gemini-3.5-transcribe-live" },
        }),
      );
      await waitFor(() =>
        reserveMetered.mock.calls.length > 0 ? true : undefined,
      );
      client.close(1000);
      await new Promise((r) => setTimeout(r, 40));

      resolveReserve({
        hold: { id: "0193a000-0000-7000-8000-000000000999" },
        model: {
          id: GEMINI_MODEL_ID,
          provider: "google",
          model: "gemini-3.5-transcribe-live",
        },
      });
      await waitFor(() =>
        mocks.outboxEnqueue.mock.calls.length > 0 ? true : undefined,
      );
      expect(upstreamConnected).toBe(false);
      expect(mocks.outboxEnqueue.mock.calls[0]?.[1]).toEqual({
        holdId: "0193a000-0000-7000-8000-000000000999",
        action: "release",
      });
    } finally {
      gwWss.close();
      await gw.close();
      mockGoogleWss.close();
    }
  });

  test("releases hold on zero-audio sessions for Deepgram and Gemini Live", async () => {
    const mockDgWss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise<void>((r) => mockDgWss.once("listening", r));
    const dgAddr = mockDgWss.address();
    const dgPort = typeof dgAddr === "object" && dgAddr ? dgAddr.port : 0;

    const { service, mocks } = createMockService();
    const gwWss = new WebSocketServer({ noServer: true });
    const gw = await startHttpWsServer((req, socket, head) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (url.pathname.includes("deepgram")) {
        void handleDeepgramLiveUpgrade(req, socket, head, service, gwWss, {
          upstreamBaseUrl: `ws://127.0.0.1:${dgPort}`,
        });
      } else {
        void handleGeminiLiveUpgrade(req, socket, head, service, gwWss, {
          upstreamUrl: `ws://127.0.0.1:${dgPort}`,
        });
      }
    });

    try {
      const dgClient = new WebSocket(
        `ws://127.0.0.1:${gw.port}/api/v1/stt/deepgram/v1/listen?model=nova-3`,
        {
          headers: {
            Authorization: "Token gw-key",
            "X-Billing-Account-Id": ACCOUNT_ID,
          },
        },
      );
      await new Promise<void>((r, rej) => {
        dgClient.once("open", () => r());
        dgClient.once("error", rej);
      });
      dgClient.close(1000);
      await waitFor(() =>
        mocks.outboxEnqueue.mock.calls.length > 0 ? true : undefined,
      );
      expect(mocks.outboxEnqueue.mock.calls[0]?.[1]).toEqual({
        holdId: "0193a000-0000-7000-8000-000000000999",
        action: "release",
      });

      const glClient = new WebSocket(
        `ws://127.0.0.1:${gw.port}/api/v1/live/google?model=gemini-3.5-transcribe-live`,
        {
          headers: {
            Authorization: "Bearer gw-key",
            "X-Billing-Account-Id": ACCOUNT_ID,
          },
        },
      );
      await new Promise<void>((r, rej) => {
        glClient.once("open", () => r());
        glClient.once("error", rej);
      });
      glClient.close(1000);
      await waitFor(() =>
        mocks.outboxEnqueue.mock.calls.length > 1 ? true : undefined,
      );
      expect(mocks.outboxEnqueue.mock.calls[1]?.[1]).toEqual({
        holdId: "0193a000-0000-7000-8000-000000000999",
        action: "release",
      });
    } finally {
      gwWss.close();
      await gw.close();
      mockDgWss.close();
    }
  });

  test("closes Deepgram Live and Gemini Live with 4402 when heartbeat extendHold returns 402", async () => {
    const mockUpstream = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise<void>((r) => mockUpstream.once("listening", r));
    const uAddr = mockUpstream.address();
    const uPort = typeof uAddr === "object" && uAddr ? uAddr.port : 0;

    const extendHold = makeSpy(async () => {
      throw new HttpException({ code: "INSUFFICIENT_CREDITS" }, 402);
    });
    const { service } = createMockService({
      billing: {
        reserveMetered: makeSpy(async () => ({
          hold: { id: "0193a000-0000-7000-8000-000000000999" },
          model: { id: DG_MODEL_ID, provider: "deepgram", model: "nova-3" },
        })),
        authorizeByok: makeSpy(async () => ({ allowed: true })),
        extendHold,
      },
    });
    const gwWss = new WebSocketServer({ noServer: true });
    const gw = await startHttpWsServer((req, socket, head) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (url.pathname.includes("deepgram")) {
        void handleDeepgramLiveUpgrade(req, socket, head, service, gwWss, {
          upstreamBaseUrl: `ws://127.0.0.1:${uPort}`,
          heartbeatIntervalMs: 30,
        });
      } else {
        void handleGeminiLiveUpgrade(req, socket, head, service, gwWss, {
          upstreamUrl: `ws://127.0.0.1:${uPort}`,
          heartbeatIntervalMs: 30,
        });
      }
    });

    try {
      const dgClient = new WebSocket(
        `ws://127.0.0.1:${gw.port}/api/v1/stt/deepgram/v1/listen?model=nova-3`,
        {
          headers: {
            Authorization: "Bearer gw-key",
            "X-Billing-Account-Id": ACCOUNT_ID,
          },
        },
      );
      const dgCloseCode = await new Promise<number>((resolve) => {
        dgClient.once("close", (code) => resolve(code));
      });
      expect(dgCloseCode).toBe(4402);
      expect(extendHold.mock.calls[0]?.[3]).toEqual({ audio_seconds: "120" });

      const glClient = new WebSocket(
        `ws://127.0.0.1:${gw.port}/api/v1/live/google?model=gemini-3.5-transcribe-live`,
        {
          headers: {
            Authorization: "Bearer gw-key",
            "X-Billing-Account-Id": ACCOUNT_ID,
          },
        },
      );
      const glClosePromise = new Promise<number>((resolve) => {
        glClient.once("close", (code) => resolve(code));
      });
      await new Promise<void>((r, rej) => {
        glClient.once("open", () => r());
        glClient.once("error", rej);
      });
      glClient.send(
        JSON.stringify({
          setup: { model: "models/gemini-3.5-transcribe-live" },
        }),
      );
      expect(await glClosePromise).toBe(4402);
      expect(extendHold.mock.calls[1]?.[3]).toEqual({
        audio_input_tokens: "3840",
        output_tokens: "512",
      });
    } finally {
      gwWss.close();
      await gw.close();
      mockUpstream.close();
    }
  });

  test("releases hold and terminates upstream on Deepgram pre-upgrade client disconnect", async () => {
    const net = await import("node:net");
    let upstreamTerminated = false;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const sockets = new Set<import("node:stream").Duplex>();
    const mockDgWss = new WebSocketServer({ noServer: true });
    const mockDgHttp = createServer();
    mockDgHttp.on("upgrade", (req, sock, head) => {
      sockets.add(sock);
      sock.once("close", () => {
        upstreamTerminated = true;
        sockets.delete(sock);
      });
      const timer = setTimeout(() => {
        if (sock.destroyed) {
          upstreamTerminated = true;
          return;
        }
        mockDgWss.handleUpgrade(req, sock, head, (ws) => {
          ws.on("close", () => {
            upstreamTerminated = true;
          });
        });
      }, 60);
      timers.push(timer);
    });
    await new Promise<void>((r) => mockDgHttp.listen(0, "127.0.0.1", r));
    const dgAddr = mockDgHttp.address();
    const dgPort = typeof dgAddr === "object" && dgAddr ? dgAddr.port : 0;

    const { service, mocks } = createMockService();
    const gwWss = new WebSocketServer({ noServer: true });
    const gw = await startHttpWsServer((req, socket, head) => {
      void handleDeepgramLiveUpgrade(req, socket, head, service, gwWss, {
        upstreamBaseUrl: `ws://127.0.0.1:${dgPort}`,
      });
    });

    try {
      const rawClient = net.connect(gw.port, "127.0.0.1", () => {
        rawClient.write(
          `GET /api/v1/stt/deepgram/v1/listen?model=nova-3 HTTP/1.1\r\n` +
            `Host: 127.0.0.1:${gw.port}\r\n` +
            `Upgrade: websocket\r\n` +
            `Connection: Upgrade\r\n` +
            `Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n` +
            `Sec-WebSocket-Version: 13\r\n` +
            `Authorization: Token gw-key\r\n` +
            `X-Billing-Account-Id: ${ACCOUNT_ID}\r\n\r\n`,
        );
      });
      await waitFor(() =>
        mocks.outboxBegin.mock.calls.length > 0 ? true : undefined,
      );
      await new Promise((r) => setTimeout(r, 15));
      rawClient.destroy();

      await waitFor(() =>
        mocks.outboxEnqueue.mock.calls.length > 0 ? true : undefined,
      );
      expect(mocks.outboxEnqueue.mock.calls[0]?.[1]).toEqual({
        holdId: "0193a000-0000-7000-8000-000000000999",
        action: "release",
      });
      await waitFor(() => (upstreamTerminated ? true : undefined));
    } finally {
      for (const timer of timers) clearTimeout(timer);
      for (const sock of sockets) sock.destroy();
      gwWss.close();
      await gw.close();
      mockDgWss.close();
      mockDgHttp.closeAllConnections();
      await new Promise<void>((r) => mockDgHttp.close(() => r()));
    }
  });

  test("tracks cumulative prompt tokens without double-counting when per-turn output shrinks", () => {
    const tracker = new GeminiLiveUsageTracker();
    tracker.recordServerMessage(
      JSON.stringify({
        usageMetadata: {
          promptTokenCount: 100,
          responseTokenCount: 50,
          totalTokenCount: 150,
          promptTokensDetails: [{ modality: "AUDIO", tokenCount: 100 }],
        },
      }),
    );
    tracker.recordServerMessage(
      JSON.stringify({
        usageMetadata: {
          promptTokenCount: 180,
          responseTokenCount: 20,
          totalTokenCount: 200,
          promptTokensDetails: [{ modality: "AUDIO", tokenCount: 180 }],
        },
      }),
    );
    expect(tracker.toMeteredUsage("ok").meters).toEqual({
      audio_input_tokens: "180",
      output_tokens: "70",
    });
  });

  test("rejects Gemini Live pre-upgrade with 401 when auth fails without ?model=", async () => {
    const { service } = createMockService({
      auth: {
        authenticate: async () => {
          throw new HttpException({ code: "INVALID_API_KEY" }, 401);
        },
      },
    });
    const gwWss = new WebSocketServer({ noServer: true });
    const gw = await startHttpWsServer((req, socket, head) => {
      void handleGeminiLiveUpgrade(req, socket, head, service, gwWss);
    });
    try {
      const status = await new Promise<number>((resolve) => {
        const ws = new WebSocket(
          `ws://127.0.0.1:${gw.port}/api/v1/live/google`,
          {
            headers: {
              Authorization: "Bearer bad-key",
              "X-Billing-Account-Id": ACCOUNT_ID,
            },
          },
        );
        ws.on("unexpected-response", (_req, res) => {
          resolve(res.statusCode ?? 0);
        });
      });
      expect(status).toBe(401);
    } finally {
      gwWss.close();
      await gw.close();
    }
  });

  test("releases hold when queued Gemini Live audio never reaches a failing upstream", async () => {
    const mockGoogleHttp = createServer();
    mockGoogleHttp.on("upgrade", (_req, sock) => {
      sock.write("HTTP/1.1 503 Service Unavailable\r\n\r\n");
      sock.destroy();
    });
    await new Promise<void>((r) => mockGoogleHttp.listen(0, "127.0.0.1", r));
    const gAddr = mockGoogleHttp.address();
    const gPort = typeof gAddr === "object" && gAddr ? gAddr.port : 0;

    const { service, mocks } = createMockService();
    const gwWss = new WebSocketServer({ noServer: true });
    const gw = await startHttpWsServer((req, socket, head) => {
      void handleGeminiLiveUpgrade(req, socket, head, service, gwWss, {
        upstreamUrl: `ws://127.0.0.1:${gPort}`,
      });
    });
    try {
      const client = new WebSocket(
        `ws://127.0.0.1:${gw.port}/api/v1/live/google`,
        {
          headers: {
            Authorization: "Bearer gw-key",
            "X-Billing-Account-Id": ACCOUNT_ID,
          },
        },
      );
      const closePromise = new Promise<number>((resolve) => {
        client.once("close", (code) => resolve(code));
      });
      await new Promise<void>((r, rej) => {
        client.once("open", () => r());
        client.once("error", rej);
      });
      client.send(
        JSON.stringify({
          setup: { model: "models/gemini-3.5-transcribe-live" },
        }),
      );
      client.send(
        JSON.stringify({
          realtimeInput: {
            audio: {
              mimeType: "audio/pcm;rate=16000",
              data: Buffer.alloc(32000).toString("base64"),
            },
          },
        }),
      );
      await closePromise;
      await waitFor(() =>
        mocks.outboxEnqueue.mock.calls.length > 0 ? true : undefined,
      );
      expect(mocks.outboxEnqueue.mock.calls[0]?.[1]).toEqual({
        holdId: "0193a000-0000-7000-8000-000000000999",
        action: "release",
      });
    } finally {
      gwWss.close();
      await gw.close();
      mockGoogleHttp.closeAllConnections();
      await new Promise<void>((r) => mockGoogleHttp.close(() => r()));
    }
  });

  test("closes Deepgram Live and Gemini Live when heartbeat extendHold returns 409 or 429", async () => {
    const mockUpstream = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise<void>((r) => mockUpstream.once("listening", r));
    const uAddr = mockUpstream.address();
    const uPort = typeof uAddr === "object" && uAddr ? uAddr.port : 0;

    let callCount = 0;
    const extendHold = makeSpy(async () => {
      callCount += 1;
      if (callCount === 1) {
        throw new HttpException({ code: "HOLD_EXPIRED" }, 409);
      }
      throw new HttpException({ code: "LIMIT_EXCEEDED" }, 429);
    });
    const { service } = createMockService({
      billing: {
        reserveMetered: makeSpy(async () => ({
          hold: { id: "0193a000-0000-7000-8000-000000000999" },
          model: { id: DG_MODEL_ID, provider: "deepgram", model: "nova-3" },
        })),
        authorizeByok: makeSpy(async () => ({ allowed: true })),
        extendHold,
      },
    });
    const gwWss = new WebSocketServer({ noServer: true });
    const gw = await startHttpWsServer((req, socket, head) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (url.pathname.includes("deepgram")) {
        void handleDeepgramLiveUpgrade(req, socket, head, service, gwWss, {
          upstreamBaseUrl: `ws://127.0.0.1:${uPort}`,
          heartbeatIntervalMs: 30,
        });
      } else {
        void handleGeminiLiveUpgrade(req, socket, head, service, gwWss, {
          upstreamUrl: `ws://127.0.0.1:${uPort}`,
          heartbeatIntervalMs: 30,
        });
      }
    });

    try {
      const dgClient = new WebSocket(
        `ws://127.0.0.1:${gw.port}/api/v1/stt/deepgram/v1/listen?model=nova-3`,
        {
          headers: {
            Authorization: "Bearer gw-key",
            "X-Billing-Account-Id": ACCOUNT_ID,
          },
        },
      );
      const dgCloseCode = await new Promise<number>((resolve) => {
        dgClient.once("close", (code) => resolve(code));
      });
      expect(dgCloseCode).toBe(4409);

      const glClient = new WebSocket(
        `ws://127.0.0.1:${gw.port}/api/v1/live/google?model=gemini-3.5-transcribe-live`,
        {
          headers: {
            Authorization: "Bearer gw-key",
            "X-Billing-Account-Id": ACCOUNT_ID,
          },
        },
      );
      const glClosePromise = new Promise<number>((resolve) => {
        glClient.once("close", (code) => resolve(code));
      });
      await new Promise<void>((r, rej) => {
        glClient.once("open", () => r());
        glClient.once("error", rej);
      });
      glClient.send(
        JSON.stringify({
          setup: { model: "models/gemini-3.5-transcribe-live" },
        }),
      );
      expect(await glClosePromise).toBe(4429);
    } finally {
      gwWss.close();
      await gw.close();
      mockUpstream.close();
    }
  });

  test("GeminiLiveUsageTracker prevents double-counting when cachedContentTokenCount grows cumulatively", () => {
    const tracker = new GeminiLiveUsageTracker();
    tracker.recordServerMessage(
      JSON.stringify({
        usageMetadata: {
          promptTokenCount: 100,
          cachedContentTokenCount: 10,
          promptTokensDetails: [{ modality: "AUDIO", tokenCount: 20 }],
          responseTokenCount: 5,
        },
      }),
    );
    tracker.recordServerMessage(
      JSON.stringify({
        usageMetadata: {
          promptTokenCount: 120,
          cachedContentTokenCount: 40,
          promptTokensDetails: [{ modality: "AUDIO", tokenCount: 20 }],
          responseTokenCount: 10,
        },
      }),
    );
    const usage = tracker.toMeteredUsage("ok");
    const totalPrompt =
      Number(usage.meters.input_tokens ?? 0) +
      Number(usage.meters.cached_input_tokens ?? 0) +
      Number(usage.meters.audio_input_tokens ?? 0);
    expect(totalPrompt).toBe(120);
    expect(usage.meters.output_tokens).toBe("10");
  });

  test("handleDeepgramBatchHttp releases hold on zero duration and reports discrepancy on network error", async () => {
    const enqueued: Array<{ delivery: { action: string } }> = [];
    const discrepancies: Array<{ holdId: string; reason: string }> = [];
    const { service } = createMockService({
      outbox: {
        findExisting: makeSpy(async () => null),
        begin: makeSpy(async () => ({ created: true, response: null })),
        enqueue: makeSpy(async (_key: string, delivery: { action: string }) => {
          enqueued.push({ delivery });
        }),
        flush: makeSpy(async () => undefined),
      },
      billing: {
        reserveMetered: makeSpy(async () => ({
          hold: { id: "hold-dg-zero" },
          model: { id: "m-dg", provider: "deepgram", model: "nova-3" },
        })),
        authorizeByok: makeSpy(async () => ({ allowed: true })),
        reportDiscrepancy: makeSpy(
          async (_p: string, holdId: string, reason: string) => {
            discrepancies.push({ holdId, reason });
          },
        ),
      },
    });

    await handleDeepgramBatchHttp(service, {
      authContext: {
        mode: "s2s",
        productId: PRODUCT_ID,
        productCode: "tyco",
        principalKey: "s2s:test",
      },
      idempotencyKey: "dg-zero",
      query: {},
      contentType: "audio/wav",
      body: Buffer.from([1, 2, 3]),
      fetchImpl: async () =>
        new Response(JSON.stringify({ metadata: { duration: 0 } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });
    expect(enqueued[0]?.delivery.action).toBe("release");

    await expect(
      handleDeepgramBatchHttp(service, {
        authContext: {
          mode: "s2s",
          productId: PRODUCT_ID,
          productCode: "tyco",
          principalKey: "s2s:test",
        },
        idempotencyKey: "dg-net-err",
        query: {},
        contentType: "audio/wav",
        body: Buffer.from([1, 2, 3]),
        fetchImpl: async () => {
          throw new Error("socket hang up");
        },
      }),
    ).rejects.toMatchObject({ status: 503 });
    expect(discrepancies).toEqual([
      { holdId: "hold-dg-zero", reason: "provider_outcome_unknown" },
    ]);
  });
});
