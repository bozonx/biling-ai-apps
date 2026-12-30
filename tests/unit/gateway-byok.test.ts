import nock from "nock";
import { HttpException } from "@nestjs/common";
import { CredentialCache } from "../../apps/gateway/src/credential-cache.js";
import { CommitOutbox } from "../../apps/gateway/src/outbox.js";

const origEnv = { ...process.env };
process.env.DATABASE_URL =
  "postgresql://billing:billing@localhost:5433/billing";
process.env.REDIS_HOST = "localhost";
process.env.REDIS_PORT = "6380";
process.env.GATEWAY_PORT = "3011";
process.env.BILLING_API_URL = "http://billing.local";
process.env.OPENAI_API_KEY = "env-platform-key";

const { GatewayService } = await import("../../apps/gateway/src/module.js");

type BillingClientLike = ConstructorParameters<typeof CredentialCache>[0];

beforeEach(() => {
  process.env.DATABASE_URL =
    "postgresql://billing:billing@localhost:5433/billing";
  process.env.REDIS_HOST = "localhost";
  process.env.REDIS_PORT = "6380";
  process.env.GATEWAY_PORT = "3011";
  process.env.BILLING_API_URL = "http://billing.local";
  process.env.OPENAI_API_KEY = "env-platform-key";
});

afterEach(() => {
  nock.cleanAll();
  process.env = { ...origEnv };
});

test("CredentialCache merges product credentials over env, falls back on error, and invalidates via pub/sub", async () => {
  let fetchCount = 0;
  let shouldFail = false;
  const billing = {
    productCredentials: async () => {
      fetchCount += 1;
      if (shouldFail) throw new Error("unavailable");
      return {
        productId: "019a85e0-1111-7111-8111-111111111111",
        credentials: [
          {
            provider: "openai",
            apiKey: "db-product-key",
            config: { organizationId: "org-1" },
            source: "product" as const,
          },
        ],
      };
    },
    accountCredential: async (accountId: string, provider: string) => ({
      credential: {
        provider,
        apiKey: `acc-${accountId}-key`,
        config: null,
        source: "account" as const,
      },
    }),
  } as unknown as BillingClientLike;

  const cache = new CredentialCache(billing);

  const first = await cache.getPlatformCredentials("prod-key", {
    openai: "env-key",
    anthropic: "env-anthropic",
  });
  expect(first.keys.openai).toBe("db-product-key");
  expect(first.keys.anthropic).toBe("env-anthropic");
  expect(first.configs.openai).toEqual({ organizationId: "org-1" });
  expect(fetchCount).toBe(1);

  // Cached hit
  await cache.getPlatformCredentials("prod-key", { openai: "env-key" });
  expect(fetchCount).toBe(1);

  // Invalidate via pub/sub message
  cache.handleInvalidationMessage(
    JSON.stringify({
      scope: "product",
      productId: "019a85e0-1111-7111-8111-111111111111",
      provider: "openai",
    }),
  );
  shouldFail = true;
  const fallback = await cache.getPlatformCredentials("prod-key", {
    openai: "env-key",
  });
  expect(fallback.keys.openai).toBe("env-key");
  expect(fetchCount).toBe(2);
});

test("CredentialCache isolates product caches by API key and invalidates only matching productId", async () => {
  const productA = "019a85e0-1111-7111-8111-111111111111";
  const productB = "019a85e0-2222-7222-8222-222222222222";
  const counts: Record<string, number> = { "key-a": 0, "key-b": 0 };
  const billing = {
    productCredentials: async (productId: string) => {
      counts[productId] = (counts[productId] ?? 0) + 1;
      return {
        productId,
        credentials: [
          {
            provider: "openai",
            apiKey: productId === productA ? "openai-a" : "openai-b",
            config: null,
            source: "product" as const,
          },
        ],
      };
    },
    accountCredential: async (
      productId: string,
      _accountId: string,
      provider: string,
    ) => ({
      credential: {
        provider,
        apiKey: `${productId}-acc`,
        config: null,
        source: "account" as const,
      },
    }),
  } as unknown as BillingClientLike;

  const cache = new CredentialCache(billing);
  const resA = await cache.getPlatformCredentials(productA, {});
  const resB = await cache.getPlatformCredentials(productB, {});
  expect(resA.keys.openai).toBe("openai-a");
  expect(resB.keys.openai).toBe("openai-b");
  expect(counts[productA]).toBe(1);
  expect(counts[productB]).toBe(1);

  cache.handleInvalidationMessage(
    JSON.stringify({ scope: "product", productId: productA }),
  );
  await cache.getPlatformCredentials(productA, {});
  await cache.getPlatformCredentials(productB, {});
  expect(counts[productA]).toBe(2);
  expect(counts[productB]).toBe(1);
});

test("gateway BYOK skips reserveMetered, uses transient/stored key, records zero-cost usage, and never falls back on 401/429", async () => {
  const accountId = "019a85e0-1111-7111-8111-111111111111";
  const featureId = "019a85e0-2222-7222-8222-222222222222";
  const modelId = "019a85e0-3333-7333-8333-333333333333";
  const productId = "019a85e0-4444-7444-8444-444444444444";
  const authCtx = {
    mode: "s2s" as const,
    productId,
    productCode: "tyco",
    principalKey: "s2s:test",
  };

  let entitlementsResult: Record<string, boolean | number | string> = {
    "byok.allowed": true,
  };
  let authorizeError: Error | undefined;
  let authorizeCalled = 0;
  let reserveCalled = 0;
  const recordedByok: unknown[] = [];

  const service = new GatewayService();
  // Patch billing client methods on the service instance
  (service as unknown as { billing: BillingClientLike }).billing = {
    catalogModels: async () => ({
      models: [
        {
          id: modelId,
          provider: "openai",
          model: "gpt-4o-mini",
          variant: "standard",
          kind: "llm",
          status: "active",
          hasActivePrice: true,
        },
      ],
      features: [{ id: featureId, key: "llm.chat", defaultModelId: modelId }],
    }),
    entitlements: async () => ({ entitlements: entitlementsResult }),
    authorizeByok: async () => {
      authorizeCalled += 1;
      if (authorizeError) throw authorizeError;
      return {
        allowed: true as const,
        model: {
          id: modelId,
          provider: "openai",
          model: "gpt-4o-mini",
          variant: "standard",
          kind: "llm",
        },
      };
    },
    reserveMetered: async () => {
      reserveCalled += 1;
      throw new Error("reserveMetered must not be called in BYOK mode");
    },
    productCredentials: async () => ({
      productId: "019a85e0-4444-7444-8444-444444444444",
      credentials: [],
    }),
    accountCredential: async () => ({ credential: null }),
    recordByokUsage: async (_productId: string, payload: unknown) => {
      recordedByok.push(payload);
      return {
        id: "019a85e0-5555-7555-8555-555555555555",
        byok: true as const,
        costNanos: "0" as const,
        creditsChargedMilli: "0" as const,
      };
    },
  } as unknown as BillingClientLike;
  (service as unknown as { credentialCache: CredentialCache }).credentialCache =
    new CredentialCache(
      (service as unknown as { billing: BillingClientLike }).billing,
    );
  const enqueuedByok: unknown[] = [];
  (
    service as unknown as {
      outbox: {
        enqueueStandalone: (
          _key: string,
          _fp: string,
          delivery: {
            action: string;
            idempotencyKey?: string;
            payload?: unknown;
          },
          _response: unknown,
          _productId: string,
        ) => Promise<void>;
        flush: () => Promise<void>;
      };
    }
  ).outbox = {
    enqueueStandalone: async (_key, _fp, delivery, _response, pId) => {
      enqueuedByok.push(delivery);
      if (delivery.action === "byok_usage") {
        await (
          service as unknown as {
            billing: {
              recordByokUsage: (
                productId: string,
                payload: unknown,
                idempotencyKey: string,
              ) => Promise<unknown>;
            };
          }
        ).billing.recordByokUsage(
          pId,
          delivery.payload,
          delivery.idempotencyKey ?? "k",
        );
      }
    },
    flush: async () => undefined,
  };

  // 1. Denied when byok.allowed is false
  entitlementsResult = {};
  await expect(
    service.chatCompletion(
      authCtx,
      "k1",
      {
        model: "openai/gpt-4o-mini",
        messages: [{ role: "user", content: "hi" }],
      },
      { accountId, featureId, byokMode: "byok", byokApiKey: "sk-user-1" },
    ),
  ).rejects.toMatchObject({ response: { code: "BYOK_NOT_ALLOWED" } });

  // 2. Allowed but missing key in explicit byok mode
  entitlementsResult = { "byok.allowed": true };
  await expect(
    service.chatCompletion(
      authCtx,
      "k2",
      {
        model: "openai/gpt-4o-mini",
        messages: [{ role: "user", content: "hi" }],
      },
      { accountId, featureId, byokMode: "byok" },
    ),
  ).rejects.toMatchObject({ response: { code: "BYOK_KEY_NOT_CONFIGURED" } });

  // 3. Transient key success -> skips reserveMetered, records byok usage
  nock("https://api.openai.com", {
    reqheaders: { authorization: "Bearer sk-user-transient" },
  })
    .post("/v1/responses")
    .reply(200, {
      id: "resp_1",
      object: "response",
      created_at: 1,
      status: "completed",
      model: "gpt-4o-mini",
      output: [
        {
          id: "msg_1",
          type: "message",
          role: "assistant",
          status: "completed",
          content: [{ type: "output_text", text: "hello", annotations: [] }],
        },
      ],
      usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 },
    });

  const ok = (await service.chatCompletion(
    authCtx,
    "k3",
    {
      model: "openai/gpt-4o-mini",
      messages: [{ role: "user", content: "hi" }],
    },
    { accountId, featureId, byokApiKey: "sk-user-transient" },
  )) as { choices: Array<{ message: { content: string } }> };
  expect(ok.choices[0]?.message.content).toBe("hello");
  expect(reserveCalled).toBe(0);
  expect(recordedByok).toHaveLength(1);
  expect(recordedByok[0]).toMatchObject({
    accountId,
    featureId,
    modelId,
    status: "ok",
  });

  // 4. 401 from provider -> BYOK_PROVIDER_AUTH_FAILED (no fallback!)
  nock("https://api.openai.com")
    .post("/v1/responses")
    .reply(401, { error: { message: "bad key" } });
  await expect(
    service.chatCompletion(
      authCtx,
      "k4",
      {
        model: "openai/gpt-4o-mini",
        messages: [{ role: "user", content: "hi" }],
      },
      { accountId, featureId, byokMode: "byok", byokApiKey: "sk-bad" },
    ),
  ).rejects.toMatchObject({ response: { code: "BYOK_PROVIDER_AUTH_FAILED" } });
  expect(reserveCalled).toBe(0);

  // 5. 429 from provider -> BYOK_PROVIDER_QUOTA_EXCEEDED (no fallback!)
  nock("https://api.openai.com")
    .post("/v1/responses")
    .reply(429, { error: { message: "rate limit" } });
  await expect(
    service.chatCompletion(
      authCtx,
      "k5",
      {
        model: "openai/gpt-4o-mini",
        messages: [{ role: "user", content: "hi" }],
      },
      { accountId, featureId, byokMode: "byok", byokApiKey: "sk-quota" },
    ),
  ).rejects.toMatchObject({
    response: { code: "BYOK_PROVIDER_QUOTA_EXCEEDED" },
  });
  expect(reserveCalled).toBe(0);
  expect(authorizeCalled).toBe(3);

  // 6. authorizeByok rejects ENTITLEMENT_DENIED (403) and LIMIT_EXCEEDED (429)
  authorizeError = new HttpException({ code: "ENTITLEMENT_DENIED" }, 403);
  await expect(
    service.chatCompletion(
      authCtx,
      "k6",
      {
        model: "openai/gpt-4o-mini",
        messages: [{ role: "user", content: "hi" }],
      },
      { accountId, featureId, byokMode: "byok", byokApiKey: "sk-user-ok" },
    ),
  ).rejects.toMatchObject({ response: { code: "ENTITLEMENT_DENIED" } });

  authorizeError = new HttpException({ code: "LIMIT_EXCEEDED" }, 429);
  await expect(
    service.chatCompletion(
      authCtx,
      "k7",
      {
        model: "openai/gpt-4o-mini",
        messages: [{ role: "user", content: "hi" }],
      },
      { accountId, featureId, byokMode: "byok", byokApiKey: "sk-user-ok" },
    ),
  ).rejects.toMatchObject({ response: { code: "LIMIT_EXCEEDED" } });
  expect(reserveCalled).toBe(0);

  await service.onModuleDestroy();
});

test("CommitOutbox delivers byok_usage entries without hold_id", async () => {
  const queries: string[] = [];
  const delivered: Array<{
    productId: string;
    payload: unknown;
    idempotencyKey: string;
  }> = [];
  const pendingRow = {
    request_key: "byok:k1",
    product_id: "019a85e0-4444-7444-8444-444444444444",
    payload: {
      action: "byok_usage" as const,
      idempotencyKey: "k1",
      payload: {
        accountId: "019a85e0-1111-7111-8111-111111111111",
        featureId: "019a85e0-2222-7222-8222-222222222222",
        meters: { input_tokens: "10", output_tokens: "5" },
        status: "ok" as const,
      },
    },
  };
  const mockClient = {
    query: async (sql: string) => {
      queries.push(sql);
      if (sql.includes("FOR UPDATE SKIP LOCKED")) {
        return { rows: [pendingRow] };
      }
      return { rows: [] };
    },
    release: () => undefined,
  };
  const pool = {
    query: async (sql: string) => {
      queries.push(sql);
      return { rows: [] };
    },
    connect: async () => mockClient,
  };
  const billing = {
    recordByokUsage: async (
      productId: string,
      payload: unknown,
      idempotencyKey: string,
    ) => {
      delivered.push({ productId, payload, idempotencyKey });
      return {
        id: "019a85e0-5555-7555-8555-555555555555",
        byok: true as const,
        costNanos: "0" as const,
        creditsChargedMilli: "0" as const,
      };
    },
    reportDiscrepancy: async () => {
      throw new Error("must not be called for BYOK outbox rows");
    },
  };

  const outbox = new CommitOutbox(
    pool as unknown as ConstructorParameters<typeof CommitOutbox>[0],
    billing as unknown as ConstructorParameters<typeof CommitOutbox>[1],
  );
  await outbox.flush();

  expect(delivered).toHaveLength(1);
  expect(delivered[0]?.productId).toBe("019a85e0-4444-7444-8444-444444444444");
  expect(delivered[0]?.idempotencyKey).toBe("k1");
  expect(queries.some((q) => q.includes("hold_id IS NOT NULL"))).toBe(true);
  expect(
    queries.some(
      (q) => q.includes("state='delivered'") && !q.includes("api_key=NULL"),
    ),
  ).toBe(true);
});
