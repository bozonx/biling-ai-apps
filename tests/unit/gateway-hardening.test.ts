import { BadRequestException, ConflictException } from "@nestjs/common";
import { BillingHttpError } from "../../packages/client/src/index.js";
import { TtlCache } from "../../apps/gateway/src/ttl-cache.js";
import { runMeteredOperation } from "../../apps/gateway/src/execution.js";
import { CommitOutbox } from "../../apps/gateway/src/outbox.js";
import {
  resolveCorsConfig,
  matchCorsOrigin,
} from "../../apps/gateway/src/cors.js";
import {
  estimateOpenAiInputTokens,
  toModelMessages,
} from "../../apps/gateway/src/openai-chat.js";
import {
  buildDeepgramUpstreamUrl,
  handleDeepgramBatchHttp,
} from "../../apps/gateway/src/stt-deepgram.js";
import type { GatewayService } from "../../apps/gateway/src/module.js";

test("releases the reserved credits if the client disconnects before dispatch", async () => {
  const deliveries: unknown[] = [];
  const service = {
    outbox: {
      async enqueue(_key: string, delivery: unknown) {
        deliveries.push(delivery);
      },
      async flush() {},
    },
  } as unknown as GatewayService;
  let executed = false;
  await expect(
    runMeteredOperation(
      service,
      {
        authContext: { productId: "product" },
        idempotencyKey: "request",
        signal: AbortSignal.abort(),
      } as Parameters<typeof runMeteredOperation>[1],
      {
        accountId: "account",
        featureId: "feature",
        modelId: "model",
        provider: "openai",
      },
      { state: "platform", hold: { id: "hold" } } as Parameters<
        typeof runMeteredOperation
      >[3],
      {
        async execute() {
          executed = true;
          throw new Error("Unexpected provider request");
        },
      },
      { mode: "platform", keys: {} } as Parameters<
        typeof runMeteredOperation
      >[5],
    ),
  ).rejects.toMatchObject({ response: { code: "CLIENT_DISCONNECTED" } });

  expect(executed).toBe(false);
  expect(deliveries).toEqual([{ holdId: "hold", action: "release" }]);
});

describe("TtlCache", () => {
  test("expires entries after TTL and evicts least-recently-used entry at maxSize", async () => {
    const cache = new TtlCache<string, number>(50, 2);
    cache.set("a", 1);
    cache.set("b", 2);
    // Touch "a" so "b" becomes LRU
    expect(cache.get("a")).toBe(1);
    cache.set("c", 3);
    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("a")).toBe(1);
    expect(cache.get("c")).toBe(3);

    await new Promise((r) => setTimeout(r, 65));
    expect(cache.get("a")).toBeUndefined();
    expect(cache.get("c")).toBeUndefined();
    expect(cache.size).toBe(0);
  });
});

describe("Gateway CORS config", () => {
  test("supports comma-separated origins and exact matching", () => {
    const cors = resolveCorsConfig({
      NODE_ENV: "production",
      GATEWAY_CORS_ORIGIN: "https://app.example.com, https://admin.example.com",
    });
    expect(cors).toEqual({
      origins: ["https://app.example.com", "https://admin.example.com"],
    });
    expect(matchCorsOrigin(cors, "https://app.example.com")).toBe(
      "https://app.example.com",
    );
    expect(matchCorsOrigin(cors, "https://evil.example.com")).toBeUndefined();
  });

  test("returns wildcard in non-prod dev mode when unset", () => {
    const cors = resolveCorsConfig({
      NODE_ENV: "development",
      DEV_ACCOUNT_ENABLED: true,
    });
    expect(matchCorsOrigin(cors, "http://localhost:3012")).toBe("*");
  });
});

describe("CommitOutbox hardening", () => {
  test("retries OpenRouter reconciliation and commits the recovered usage", async () => {
    const commits: unknown[][] = [];
    const updates: Array<{ sql: string; params?: unknown[] }> = [];
    const row = {
      request_key: "req-recover",
      product_id: "product",
      hold_id: "hold",
      attempts: 0,
      payload: {
        action: "reconcile_openrouter",
        holdId: "hold",
        generationId: "gen-example",
        deadline: Date.now() + 60_000,
      },
    };
    const pool = {
      async query(sql: string, params?: unknown[]) {
        updates.push({ sql, params });
        return { rows: [] };
      },
      async connect() {
        return {
          async query(sql: string) {
            return { rows: sql.includes("SKIP LOCKED") ? [row] : [] };
          },
          release() {},
        };
      },
    };
    const usage = {
      meters: { output_tokens: "3" },
      providerCostNanos: "500",
      status: "partial" as const,
    };
    let lookups = 0;
    const outbox = new CommitOutbox(
      pool as unknown as ConstructorParameters<typeof CommitOutbox>[0],
      {
        async commitMetered(...args: unknown[]) {
          commits.push(args);
        },
      } as unknown as ConstructorParameters<typeof CommitOutbox>[1],
      { warn() {} },
      async (productId, generationId) => {
        expect([productId, generationId]).toEqual(["product", "gen-example"]);
        if (++lookups === 1) throw new Error("Generation is still settling");
        return usage;
      },
    );
    await outbox.flush();
    expect(commits).toEqual([]);
    expect(updates.some(({ sql }) => sql.includes("attempts=attempts+1"))).toBe(
      true,
    );

    await outbox.flush();
    expect(commits).toEqual([["product", "hold", usage]]);
    expect(updates.some(({ sql }) => sql.includes("state='delivered'"))).toBe(
      true,
    );
  });

  test("throws ConflictException on IDEMPOTENCY_CONFLICT in begin()", async () => {
    const pool = {
      query: async (sql: string) => {
        if (sql.startsWith("INSERT")) return { rowCount: 0, rows: [] };
        return { rows: [{ fingerprint: "other-fp", response: null }] };
      },
    };
    const outbox = new CommitOutbox(
      pool as unknown as ConstructorParameters<typeof CommitOutbox>[0],
      {} as unknown as ConstructorParameters<typeof CommitOutbox>[1],
    );
    await expect(outbox.begin("k1", "fp1", "h1", "p1")).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  test("prevents concurrent flush() re-entrancy and stores sanitized error message", async () => {
    let claimCount = 0;
    let releaseFirstFlush!: () => void;
    const firstDeliveryStarted = new Promise<void>((resolve) => {
      releaseFirstFlush = resolve;
    });
    let allowFirstDeliveryFinish!: () => void;
    const finishGate = new Promise<void>((resolve) => {
      allowFirstDeliveryFinish = resolve;
    });
    const updates: Array<{ sql: string; params?: unknown[] }> = [];
    const warnings: string[] = [];

    const mockClient = {
      query: async (sql: string) => {
        if (sql.includes("FOR UPDATE SKIP LOCKED")) {
          claimCount += 1;
          if (claimCount > 1) return { rows: [] };
          return {
            rows: [
              {
                request_key: "req-err",
                product_id: "019a85e0-4444-7444-8444-444444444444",
                payload: {
                  holdId: "019a85e0-5555-7555-8555-555555555555",
                  action: "release" as const,
                },
              },
            ],
          };
        }
        return { rows: [] };
      },
      release: () => undefined,
    };
    const pool = {
      query: async (sql: string, params?: unknown[]) => {
        updates.push({ sql, params });
        return { rows: [] };
      },
      connect: async () => mockClient,
    };
    const billing = {
      releaseHold: async () => {
        releaseFirstFlush();
        await finishGate;
        throw new BillingHttpError(502, "UPSTREAM_DOWN");
      },
      reportDiscrepancy: async () => undefined,
    };
    const outbox = new CommitOutbox(
      pool as unknown as ConstructorParameters<typeof CommitOutbox>[0],
      billing as unknown as ConstructorParameters<typeof CommitOutbox>[1],
      { warn: (msg) => warnings.push(msg) },
    );

    const p1 = outbox.flush();
    await firstDeliveryStarted;
    // Overlapping flush must coalesce without claiming concurrently
    const p2 = outbox.flush();
    expect(claimCount).toBe(1);
    allowFirstDeliveryFinish();
    await Promise.all([p1, p2]);

    // First flush + one coalesced follow-up flush (sequential, never overlapping)
    expect(claimCount).toBe(2);
    const errUpdate = updates.find((u) =>
      u.sql.includes("attempts=attempts+1"),
    );
    expect(errUpdate).toBeDefined();
    expect(errUpdate?.params?.[1]).toBe("Billing HTTP 502: UPSTREAM_DOWN");
    expect(warnings.some((w) => w.includes("req-err"))).toBe(true);
    expect(
      updates.some((u) => u.sql.includes("DELETE FROM gateway.commit_outbox")),
    ).toBe(true);
  });

  test("marks stalled running rows unknown once and reports delivery_delayed at attempt 10", async () => {
    const queries: Array<{ sql: string; params?: unknown[] }> = [];
    const discrepancies: Array<{
      productId: string;
      holdId: string;
      reason: string;
    }> = [];
    let claimStep = 0;

    const mockClient = {
      query: async (sql: string) => {
        if (sql.includes("FOR UPDATE SKIP LOCKED")) {
          claimStep += 1;
          if (claimStep === 1) {
            return {
              rows: [
                {
                  request_key: "req-delay",
                  product_id: "019a85e0-4444-7444-8444-444444444444",
                  hold_id: "019a85e0-5555-7555-8555-555555555556",
                  attempts: 9,
                  payload: {
                    holdId: "019a85e0-5555-7555-8555-555555555556",
                    action: "release" as const,
                  },
                },
              ],
            };
          }
          return { rows: [] };
        }
        return { rows: [] };
      },
      release: () => undefined,
    };

    const pool = {
      query: async (sql: string, params?: unknown[]) => {
        queries.push({ sql, params });
        if (sql.includes("SELECT request_key,hold_id,product_id")) {
          return {
            rows: [
              {
                request_key: "req-stalled",
                hold_id: "019a85e0-5555-7555-8555-555555555555",
                product_id: "019a85e0-4444-7444-8444-444444444444",
              },
            ],
          };
        }
        return { rows: [] };
      },
      connect: async () => mockClient,
    };

    const billing = {
      releaseHold: async () => {
        throw new BillingHttpError(503, "DOWN");
      },
      reportDiscrepancy: async (
        productId: string,
        holdId: string,
        reason: string,
      ) => {
        discrepancies.push({ productId, holdId, reason });
      },
    };

    const outbox = new CommitOutbox(
      pool as unknown as ConstructorParameters<typeof CommitOutbox>[0],
      billing as unknown as ConstructorParameters<typeof CommitOutbox>[1],
      { warn: () => undefined },
    );

    await outbox.flush();
    expect(discrepancies).toEqual([
      {
        productId: "019a85e0-4444-7444-8444-444444444444",
        holdId: "019a85e0-5555-7555-8555-555555555555",
        reason: "provider_outcome_unknown",
      },
      {
        productId: "019a85e0-4444-7444-8444-444444444444",
        holdId: "019a85e0-5555-7555-8555-555555555556",
        reason: "delivery_delayed",
      },
    ]);
    expect(
      queries.some(
        (q) =>
          q.sql.includes("DELETE FROM gateway.commit_outbox") &&
          q.sql.includes("state='unknown'"),
      ),
    ).toBe(true);
    expect(
      queries.some(
        (q) =>
          q.sql.includes("UPDATE gateway.commit_outbox SET state='unknown'") &&
          q.params?.[0] === "req-stalled",
      ),
    ).toBe(true);
  });
});

describe("OpenAI chat image URL validation and token estimation", () => {
  test("rejects invalid, non-https, and private image URLs", () => {
    const badUrls = [
      "not-a-url",
      "http://example.com/a.png",
      "https://localhost/a.png",
      "https://127.0.0.1/a.png",
      "https://169.254.169.254/latest/meta-data/",
      "https://10.0.0.5/secret.png",
      "https://192.168.1.1/a.png",
      "https://172.16.0.1/a.png",
      "https://[::1]/a.png",
      "https://internal.service.local/a.png",
    ];
    for (const url of badUrls) {
      expect(() =>
        toModelMessages([
          {
            role: "user",
            content: [{ type: "image_url", image_url: { url } }],
          },
        ]),
      ).toThrow(BadRequestException);
    }
  });

  test("accepts valid https and data base64 image URLs", () => {
    const res = toModelMessages([
      {
        role: "user",
        content: [
          { type: "image_url", image_url: "https://cdn.example.com/cat.png" },
          {
            type: "image_url",
            image_url: { url: "data:image/png;base64,aGVsbG8=" },
          },
        ],
      },
    ]);
    expect(res.hasImages).toBe(true);
    expect(res.messages).toHaveLength(1);
  });

  test("estimates UTF-8 text at ~3 bytes per token instead of 1 byte per token", () => {
    const cyrillic = "Привет, мир! ".repeat(10); // ~220 bytes UTF-8
    const estimate = estimateOpenAiInputTokens({
      model: "google/gemini-2.5-flash",
      messages: [{ role: "user", content: cyrillic }],
    });
    expect(estimate).toBeLessThan(Buffer.byteLength(cyrillic));
    expect(estimate).toBeGreaterThan(30);
  });
});

describe("Deepgram batch custom baseUrl and URL validation", () => {
  test("rejects non-http(s) URL in JSON body and forwards custom baseUrl", async () => {
    const service = {
      resolveSttTarget: async () => ({
        accountId: "019a85e0-1111-7111-8111-111111111111",
        featureId: "019a85e0-2222-7222-8222-222222222222",
        model: {
          id: "019a85e0-3333-7333-8333-333333333333",
          provider: "deepgram",
          model: "nova-3",
        },
      }),
      resolveExecutionContext: async () => ({
        mode: "byok" as const,
        keys: { deepgram: "dg-key" },
        configs: { deepgram: { baseUrl: "https://proxy.deepgram.internal" } },
      }),
      billing: { authorizeByok: async () => ({ authorized: true }) },
      rethrowBilling: (e: unknown) => {
        throw e;
      },
      recordByokUsageDurable: async () => undefined,
      outbox: { findExisting: async () => null },
    } as unknown as GatewayService;

    const authContext = {
      mode: "s2s" as const,
      productId: "019a85e0-4444-7444-8444-444444444444",
      productCode: "tyco",
      principalKey: "s2s:test",
    };

    await expect(
      handleDeepgramBatchHttp(service, {
        authContext,
        idempotencyKey: "dg-bad-url",
        query: {},
        contentType: "application/json",
        body: { url: "file:///etc/passwd" },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    let calledUrl = "";
    await handleDeepgramBatchHttp(service, {
      authContext,
      idempotencyKey: "dg-custom-base",
      query: { language: "ru" },
      contentType: "application/json",
      body: { url: "https://cdn.example.com/audio.mp3" },
      fetchImpl: async (input) => {
        calledUrl = String(input);
        return new Response(
          JSON.stringify({ metadata: { duration: 4.2, request_id: "r1" } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });
    expect(calledUrl).toBe(
      buildDeepgramUpstreamUrl(
        "http",
        new URLSearchParams({ language: "ru" }),
        "nova-3",
        "https://proxy.deepgram.internal",
      ),
    );
  });
});
