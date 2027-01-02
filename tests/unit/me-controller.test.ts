import { MeController } from "../../apps/api/src/me-controller.js";
import type { Database } from "../../apps/api/src/database.js";
import type { WalletService } from "../../apps/api/src/wallet.js";

test("development account is disabled by default and always disabled in production", async () => {
  const previous = { ...process.env };
  try {
    const db = {
      billingAccount: {
        findUnique: async () => ({
          id: process.env.DEV_ACCOUNT_ID,
          email: "dev@example.com",
          country: "US",
          locale: "en-US",
          status: "active",
          owner: { displayName: "Dev User" },
          wallets: [],
        }),
      },
      subscription: { findMany: async () => [] },
      planGrant: { findMany: async () => [] },
    } as unknown as Database;
    const controller = new MeController(db, {} as WalletService);
    delete process.env.DEV_ACCOUNT_ENABLED;
    await expect(controller.account()).rejects.toThrow();
    process.env.DEV_ACCOUNT_ENABLED = "true";
    process.env.NODE_ENV = "production";
    await expect(controller.account()).rejects.toThrow();
    process.env.NODE_ENV = "test";
    process.env.DEV_ACCOUNT_ID = "019a85e0-1111-7111-8111-111111111111";
    process.env.DEV_PRODUCT_ID = "019a85e0-1111-7111-8111-111111111112";
    const result = await controller.account();
    expect(result.accountId).toBe(process.env.DEV_ACCOUNT_ID);
    expect(result.email).toBe("dev@example.com");
  } finally {
    process.env = previous;
  }
});

test("updateProfile resets emailVerifiedAt when email changes", async () => {
  const previous = { ...process.env };
  try {
    process.env.NODE_ENV = "test";
    process.env.DEV_ACCOUNT_ENABLED = "true";
    process.env.DEV_ACCOUNT_ID = "019a85e0-1111-7111-8111-111111111111";
    process.env.DEV_PRODUCT_ID = "019a85e0-1111-7111-8111-111111111112";

    let updatedData: Record<string, unknown> | undefined;
    const db = {
      $queryRaw: async () => [],
      billingAccount: {
        findUnique: async () => ({
          id: process.env.DEV_ACCOUNT_ID,
          email: "old@example.com",
          emailVerifiedAt: new Date("2026-01-01T00:00:00.000Z"),
          ownerIdentityId: "id-1",
          country: "US",
          locale: "en-US",
          status: "active",
          owner: { displayName: "Dev User" },
          wallets: [],
        }),
        update: async (args: { data: Record<string, unknown> }) => {
          updatedData = args.data;
          return args.data;
        },
      },
      subscription: { findMany: async () => [] },
      planGrant: { findMany: async () => [] },
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(db),
    } as unknown as Database;

    const controller = new MeController(db, {} as WalletService);
    await controller.updateProfile({ email: "new@example.com" });
    expect(updatedData).toEqual({
      email: "new@example.com",
      emailVerifiedAt: null,
    });

    updatedData = undefined;
    await controller.updateProfile({ email: "old@example.com" });
    expect(updatedData).toEqual({ email: "old@example.com" });
  } finally {
    process.env = previous;
  }
});

test("catalog returns plans, creditPacks, and deduplicated activePlanCodes", async () => {
  const previous = { ...process.env };
  try {
    const accountId = "019a85e0-1111-7111-8111-111111111111";
    const productId = "019a85e0-1111-7111-8111-111111111112";
    const planId = "019a85e0-1111-7111-8111-111111111113";
    const versionId = "019a85e0-1111-7111-8111-111111111114";
    const packId = "019a85e0-1111-7111-8111-111111111115";
    process.env.NODE_ENV = "test";
    process.env.DEV_ACCOUNT_ENABLED = "true";
    process.env.DEV_ACCOUNT_ID = accountId;
    process.env.DEV_PRODUCT_ID = productId;

    const db = {
      product: {
        findUnique: async () => ({
          id: productId,
          code: "app_a",
          status: "active",
        }),
        findMany: async () => [{ code: "app_a", name: "App A" }],
      },
      plan: {
        findMany: async () => [
          {
            id: planId,
            code: "pro",
            name: "Pro",
            kind: "base",
            productScope: ["app_a"],
            sortOrder: 0,
            display: {},
            versions: [
              {
                id: versionId,
                version: 1,
                creditGrantInterval: "month",
                creditGrantIntervalCount: 1,
                creditGrants: { app_a: "500000" },
                trialCreditGrants: {},
                entitlements: { app_a: { ai: true } },
                quotas: {},
                limits: {},
                effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
                offers: [],
              },
            ],
          },
        ],
      },
      creditPack: {
        findMany: async () => [
          {
            id: packId,
            code: "pack_100",
            creditsMilli: 100000n,
            validityDays: 365,
            display: {},
            offers: [],
          },
        ],
      },
      subscription: {
        findMany: async () => [{ planVersion: { plan: { code: "pro" } } }],
      },
      planGrant: {
        findMany: async () => [
          { plan: { code: "pro" }, planVersion: null },
          { plan: null, planVersion: { plan: { code: "beta" } } },
        ],
      },
    } as unknown as Database;

    const controller = new MeController(db, {} as WalletService);
    const res = await controller.catalog();
    expect(res.productId).toBe(productId);
    expect(res.productCode).toBe("app_a");
    expect(res.plans).toHaveLength(1);
    expect(res.creditPacks).toHaveLength(1);
    expect(res.activePlanCodes).toEqual(["pro", "beta"]);
  } finally {
    process.env = previous;
  }
});

test("catalog throws PRODUCT_NOT_FOUND when product does not exist or is disabled", async () => {
  const previous = { ...process.env };
  try {
    process.env.NODE_ENV = "test";
    process.env.DEV_ACCOUNT_ENABLED = "true";
    process.env.DEV_ACCOUNT_ID = "019a85e0-1111-7111-8111-111111111111";
    process.env.DEV_PRODUCT_ID = "019a85e0-1111-7111-8111-111111111112";

    const db = {
      product: {
        findUnique: async () => null,
      },
    } as unknown as Database;

    const controller = new MeController(db, {} as WalletService);
    await expect(controller.catalog()).rejects.toMatchObject({
      response: { code: "PRODUCT_NOT_FOUND" },
    });
  } finally {
    process.env = previous;
  }
});

test("wallet() awaits balance() before reading non-expired buckets", async () => {
  const previous = { ...process.env };
  try {
    process.env.NODE_ENV = "test";
    process.env.DEV_ACCOUNT_ENABLED = "true";
    const accountId = "019a85e0-1111-7111-8111-111111111111";
    const productId = "019a85e0-1111-7111-8111-111111111112";
    process.env.DEV_ACCOUNT_ID = accountId;
    process.env.DEV_PRODUCT_ID = productId;

    const events: string[] = [];
    let capturedBucketWhere: unknown;
    const wallets = {
      balance: async () => {
        events.push("balance:start");
        await Promise.resolve();
        events.push("balance:end");
        return {
          accountId,
          productId,
          balanceMilli: 500n,
          heldMilli: 100n,
          debtMilli: 0n,
        };
      },
    } as unknown as WalletService;

    const db = {
      creditBucket: {
        findMany: async (args: { where: unknown }) => {
          events.push("buckets:read");
          capturedBucketWhere = args.where;
          return [
            {
              id: "019a85e0-1111-7111-8111-111111111199",
              kind: "plan",
              grantedMilli: 1000n,
              remainingMilli: 500n,
              expiresAt: null,
              createdAt: new Date("2026-01-01T00:00:00Z"),
            },
          ];
        },
      },
      product: { findUnique: async () => ({ code: "app_a" }) },
      subscription: { findMany: async () => [] },
      planGrant: { findMany: async () => [] },
    } as unknown as Database;

    const controller = new MeController(db, wallets);
    const res = await controller.wallet();
    expect(events).toEqual(["balance:start", "balance:end", "buckets:read"]);
    expect(capturedBucketWhere).toEqual(
      expect.objectContaining({
        OR: [{ expiresAt: null }, { expiresAt: { gt: expect.any(Date) } }],
      }),
    );
    expect(res.planRemainingMilli).toBe("400");
    expect(res.planQuotaMilli).toBe("1000");
  } finally {
    process.env = previous;
  }
});
