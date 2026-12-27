import { randomBytes } from "node:crypto";
import nock from "nock";
import {
  ProviderCredentialsService,
  validateProviderKey,
} from "../../apps/api/src/provider-credentials.js";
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

  expect(await validateProviderKey("deepl", "any-key")).toEqual({
    valid: true,
    skipped: true,
  });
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
