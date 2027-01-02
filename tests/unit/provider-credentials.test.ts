import { randomBytes } from "node:crypto";
import nock from "nock";
import {
  ProviderCredentialsService,
  assertSafeProviderBaseUrl,
  assertSafeProviderBaseUrlAsync,
  validateProviderKey,
} from "../../apps/api/src/provider-credentials.js";
import { encryptSecret } from "../../apps/api/src/crypto.js";
import type { Database } from "../../apps/api/src/database.js";
import type { WalletService } from "../../apps/api/src/wallet.js";

const origKey = process.env.CREDENTIALS_ENCRYPTION_KEY;
const origRedisHost = process.env.REDIS_HOST;

beforeEach(() => {
  process.env.CREDENTIALS_ENCRYPTION_KEY = randomBytes(32).toString("hex");
  delete process.env.REDIS_HOST;
});

afterEach(() => {
  nock.cleanAll();
  if (origKey === undefined) delete process.env.CREDENTIALS_ENCRYPTION_KEY;
  else process.env.CREDENTIALS_ENCRYPTION_KEY = origKey;
  if (origRedisHost === undefined) delete process.env.REDIS_HOST;
  else process.env.REDIS_HOST = origRedisHost;
});

test("validateProviderKey checks provider HTTP responses", async () => {
  nock("https://api.openai.com").get("/v1/models").reply(200, { data: [] });
  expect(await validateProviderKey("openai", "sk-valid-key")).toEqual({
    valid: true,
    status: 200,
  });

  nock("https://api.openai.com").get("/v1/models").reply(401, {});
  expect(await validateProviderKey("openai", "sk-bad-key")).toEqual({
    valid: false,
    status: 401,
    errorCode: "PROVIDER_AUTH_FAILED",
  });

  nock("https://api.openai.com").get("/v1/models").reply(429, {});
  expect(await validateProviderKey("openai", "sk-rate-key")).toEqual({
    valid: false,
    status: 429,
    errorCode: "PROVIDER_RATE_LIMITED",
  });

  nock("https://api.deepl.com")
    .get("/v2/usage")
    .matchHeader("authorization", "DeepL-Auth-Key deepl-pro-key")
    .reply(200, { character_count: 10, character_limit: 500000 });
  expect(await validateProviderKey("deepl", "deepl-pro-key")).toEqual({
    valid: true,
    status: 200,
  });

  nock("https://api-free.deepl.com")
    .get("/v2/usage")
    .matchHeader("authorization", "DeepL-Auth-Key deepl-free-key:fx")
    .reply(200, { character_count: 10, character_limit: 500000 });
  expect(await validateProviderKey("deepl", "deepl-free-key:fx")).toEqual({
    valid: true,
    status: 200,
  });

  nock("https://api.deepl.com").get("/v2/usage").reply(403, {});
  expect(await validateProviderKey("deepl", "deepl-bad-key")).toEqual({
    valid: false,
    status: 403,
    errorCode: "PROVIDER_AUTH_FAILED",
  });

  nock("https://translation.googleapis.com")
    .get("/language/translate/v2/languages")
    .query({ target: "en" })
    .matchHeader("x-goog-api-key", "goog-mt-valid")
    .reply(200, { data: { languages: [] } });
  expect(
    await validateProviderKey("google_translate", "goog-mt-valid"),
  ).toEqual({
    valid: true,
    status: 200,
  });

  nock("https://translation.googleapis.com")
    .get("/language/translate/v2/languages")
    .query({ target: "en" })
    .reply(403, {});
  expect(await validateProviderKey("google_translate", "goog-mt-bad")).toEqual({
    valid: false,
    status: 403,
    errorCode: "PROVIDER_AUTH_FAILED",
  });

  expect(await validateProviderKey("elevenlabs", "any-key")).toEqual({
    valid: true,
    skipped: true,
  });
});

test("product credential tests use form values without persisting them", async () => {
  const productId = "019a85e0-1111-7111-8111-111111111111";
  const credentialId = "019a85e0-2222-7222-8222-222222222222";
  const db = {
    product: { findUnique: async () => ({ id: productId }) },
    productProviderCredential: {
      findFirst: async () => ({
        provider: "openai",
        secretEncrypted: encryptSecret("stored-key", `${productId}:openai`)
          .ciphertext,
        config: { organizationId: "stored-org" },
      }),
    },
  } as unknown as Database;
  const service = new ProviderCredentialsService(db, {} as WalletService);
  const scope = nock("https://api.openai.com")
    .get("/v1/models")
    .matchHeader("authorization", "Bearer draft-key")
    .matchHeader("openai-organization", "draft-org")
    .reply(200)
    .get("/v1/models")
    .matchHeader("authorization", "Bearer replacement-key")
    .matchHeader("openai-organization", (value) => value === undefined)
    .reply(200)
    .get("/v1/models")
    .matchHeader("authorization", "Bearer stored-key")
    .matchHeader("openai-organization", "edited-org")
    .reply(200)
    .get("/v1/models")
    .matchHeader("authorization", "Bearer stored-key")
    .matchHeader("openai-organization", "stored-org")
    .reply(200);

  expect(
    await service.testNewProductCredential(productId, {
      provider: "openai",
      apiKey: "draft-key",
      config: { organizationId: "draft-org" },
    }),
  ).toMatchObject({ valid: true });
  expect(
    await service.testProductCredential(productId, credentialId, {
      apiKey: "replacement-key",
      config: null,
    }),
  ).toMatchObject({ valid: true });
  expect(
    await service.testProductCredential(productId, credentialId, {
      config: { organizationId: "edited-org" },
    }),
  ).toMatchObject({ valid: true });
  expect(
    await service.testProductCredential(productId, credentialId),
  ).toMatchObject({
    valid: true,
  });
  expect(scope.isDone()).toBe(true);
});

test("upsertProductCredential encrypts secret, writes audit log without secret, and resolves decrypted key", async () => {
  const productId = "019a85e0-1111-7111-8111-111111111111";
  const actorId = "019a85e0-2222-7222-8222-222222222222";
  const auditLogs: Array<{ action: string; after: unknown }> = [];
  let storedRow: Record<string, unknown> | undefined;

  const db = {
    product: {
      findUnique: async () => ({ id: productId, status: "active" }),
    },
    productProviderCredential: {
      findUnique: async () => storedRow,
      findMany: async () => (storedRow ? [storedRow] : []),
      upsert: async ({ create }: { create: Record<string, unknown> }) => {
        storedRow = {
          id: "019a85e0-3333-7333-8333-333333333333",
          ...create,
          lastUsedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        return storedRow;
      },
      updateMany: async () => ({ count: 1 }),
    },
    adminAuditLog: {
      create: async ({
        data,
      }: {
        data: { action: string; after: unknown };
      }) => {
        auditLogs.push({ action: data.action, after: data.after });
        return data;
      },
    },
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>) => fn(db),
  } as unknown as Database;

  const service = new ProviderCredentialsService(db, {} as WalletService);
  const plainKey = "sk-product-secret-9876";

  const summary = await service.upsertProductCredential(
    productId,
    { provider: "openai", apiKey: plainKey, status: "active" },
    actorId,
  );

  expect(summary.keyHint).toBe("sk-...9876");
  expect("secretEncrypted" in summary).toBe(false);
  expect("apiKey" in summary).toBe(false);
  expect(String(storedRow?.secretEncrypted)).not.toContain(plainKey);
  expect(auditLogs).toHaveLength(1);
  expect(JSON.stringify(auditLogs[0])).not.toContain(plainKey);

  const resolved = await service.resolveProductCredentials(productId);
  expect(resolved.credentials).toEqual([
    {
      provider: "openai",
      apiKey: plainKey,
      config: null,
      source: "product",
    },
  ]);
});

test("upsertAccountCredential enforces byok.allowed entitlement", async () => {
  const accountId = "019a85e0-4444-7444-8444-444444444444";
  const productId = "019a85e0-1111-7111-8111-111111111111";
  let allowed = false;

  const db = {
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>) => fn(db),
    $queryRaw: async () => [],
    billingAccount: { findUnique: async () => ({ status: "active" }) },
    accountProviderCredential: {
      upsert: async ({ create }: { create: Record<string, unknown> }) => ({
        id: "019a85e0-5555-7555-8555-555555555555",
        ...create,
        lastUsedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    },
  } as unknown as Database;

  const wallets = {
    entitlements: async () => (allowed ? { "byok.allowed": true } : {}),
  } as unknown as WalletService;

  const service = new ProviderCredentialsService(db, wallets);

  await expect(
    service.upsertAccountCredential(accountId, productId, {
      provider: "openai",
      apiKey: "sk-user-key-1111",
    }),
  ).rejects.toMatchObject({ response: { code: "BYOK_NOT_ALLOWED" } });

  allowed = true;
  const saved = await service.upsertAccountCredential(accountId, productId, {
    provider: "openai",
    apiKey: "sk-user-key-1111",
  });
  expect(saved.keyHint).toBe("sk-...1111");
  expect("secretEncrypted" in saved).toBe(false);
});

test("rejects unsafe provider baseUrl values (SSRF protection)", async () => {
  expect(() => assertSafeProviderBaseUrl("http://api.openai.com/v1")).toThrow();
  expect(() => assertSafeProviderBaseUrl("https://localhost/v1")).toThrow();
  expect(() => assertSafeProviderBaseUrl("https://127.0.0.1/v1")).toThrow();
  expect(() =>
    assertSafeProviderBaseUrl("https://169.254.169.254/latest/meta-data"),
  ).toThrow();
  expect(() => assertSafeProviderBaseUrl("https://redis/v1")).toThrow();

  await expect(
    assertSafeProviderBaseUrlAsync(
      "https://internal.example.com/v1",
      async () => [{ address: "10.0.0.5", family: 4 }],
    ),
  ).rejects.toMatchObject({ response: { code: "INVALID_REQUEST" } });

  const validation = await validateProviderKey(
    "openai",
    "sk-test-key",
    { baseUrl: "https://internal.example.com/v1" },
    fetch,
    async () => [{ address: "169.254.169.254", family: 4 }],
  );
  expect(validation).toEqual({ valid: false, errorCode: "INVALID_REQUEST" });
});

test("upsertAccountCredential rejects config.baseUrl", async () => {
  const accountId = "019a85e0-4444-7444-8444-444444444444";
  const productId = "019a85e0-1111-7111-8111-111111111111";
  const db = {} as unknown as Database;
  const wallets = {
    entitlements: async () => ({ "byok.allowed": true }),
  } as unknown as WalletService;

  const service = new ProviderCredentialsService(db, wallets);
  await expect(
    service.upsertAccountCredential(accountId, productId, {
      provider: "openai",
      apiKey: "sk-user-key-1111",
      config: { baseUrl: "https://example.com/v1" },
    }),
  ).rejects.toMatchObject({ response: { code: "INVALID_REQUEST" } });
});

test("updateProductCredential validates existing decrypted key when apiKey is omitted", async () => {
  const productId = "019a85e0-1111-7111-8111-111111111111";
  const credId = "019a85e0-3333-7333-8333-333333333333";
  const actorId = "019a85e0-2222-7222-8222-222222222222";
  const existingKey = "sk-existing-secret-5555";
  const encrypted = encryptSecret(existingKey, `${productId}:openai`);

  const stored = {
    id: credId,
    productId,
    provider: "openai",
    secretEncrypted: encrypted.ciphertext,
    keyVersion: encrypted.keyVersion,
    keyHint: "sk-...5555",
    config: null,
    status: "active" as const,
    lastUsedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  let updatedConfig: unknown;
  const db = {
    productProviderCredential: {
      findFirst: async () => stored,
      update: async ({ data }: { data: { config?: unknown } }) => {
        updatedConfig = data.config;
        return { ...stored, config: data.config ?? stored.config };
      },
    },
    adminAuditLog: { create: async () => ({}) },
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>) => fn(db),
  } as unknown as Database;

  const service = new ProviderCredentialsService(db, {} as WalletService);

  nock("https://api.openai.com", {
    reqheaders: {
      authorization: `Bearer ${existingKey}`,
      "openai-organization": "org_bad",
    },
  })
    .get("/v1/models")
    .reply(401, {});

  await expect(
    service.updateProductCredential(
      productId,
      credId,
      { config: { organizationId: "org_bad" }, validate: true },
      actorId,
    ),
  ).rejects.toMatchObject({ response: { code: "PROVIDER_AUTH_FAILED" } });

  nock("https://api.openai.com", {
    reqheaders: {
      authorization: `Bearer ${existingKey}`,
      "openai-organization": "org_good",
    },
  })
    .get("/v1/models")
    .reply(200, { data: [] });

  const updated = await service.updateProductCredential(
    productId,
    credId,
    { config: { organizationId: "org_good" }, validate: true },
    actorId,
  );
  expect(updatedConfig).toEqual({ organizationId: "org_good" });
  expect(updated.config).toEqual({ organizationId: "org_good" });
});
