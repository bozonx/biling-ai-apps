import { createHash } from "node:crypto";
import { BillingController } from "../../apps/api/src/billing-controller.js";
import type { Database } from "../../apps/api/src/database.js";
import type { WalletService } from "../../apps/api/src/wallet.js";

test("S2S rejects missing keys and scopes and derives product exclusively from the key", async () => {
  let key: unknown;
  let lookupArgs: unknown;
  const lookup = async (args: unknown) => {
    lookupArgs = args;
    return key;
  };
  const calls: unknown[][] = [];
  const balance = async (...args: unknown[]) => {
    calls.push(args);
    return {
      accountId: "019a85e0-1111-7111-8111-111111111111",
      productId: "019a85e0-1111-7111-8111-111111111112",
      balanceMilli: 123n,
      heldMilli: 0n,
      debtMilli: 0n,
    };
  };
  const controller = new BillingController(
    {
      productApiKey: { findUnique: lookup, updateMany: async () => ({}) },
    } as unknown as Database,
    { balance } as unknown as WalletService,
  );
  const accountId = "019a85e0-1111-7111-8111-111111111111";
  await expect(controller.balance(undefined, accountId)).rejects.toThrow();
  key = {
    productId: "product",
    scopes: [],
    status: "active",
    revokedAt: null,
    product: { status: "active" },
  };
  await expect(
    controller.balance("Bearer secret", accountId),
  ).rejects.toThrow();
  expect(calls).toHaveLength(0);
  key = {
    productId: "product",
    scopes: ["wallets:read"],
    status: "active",
    revokedAt: null,
    expiresAt: new Date(Date.now() - 1000),
    product: { status: "active" },
  };
  await expect(
    controller.balance("Bearer secret", accountId),
  ).rejects.toThrow();
  key = {
    productId: "product",
    scopes: ["wallets:read"],
    status: "active",
    revokedAt: null,
    expiresAt: null,
    product: { status: "active" },
  };
  expect(await controller.balance("Bearer secret", accountId)).toMatchObject({
    balanceMilli: "123",
    availableMilli: "123",
    buckets: [],
  });
  expect(calls).toEqual([[accountId, "product"]]);
  expect(lookupArgs).toEqual({
    where: { keyHash: createHash("sha256").update("secret").digest("hex") },
    include: { product: true },
  });
});

test("S2S catalogPlans scopes plan version fields to current product only", async () => {
  const productId = "019a85e0-1111-7111-8111-111111111112";
  const planId = "019a85e0-1111-7111-8111-111111111113";
  const versionId = "019a85e0-1111-7111-8111-111111111114";
  const controller = new BillingController(
    {
      productApiKey: {
        findUnique: async () => ({
          id: "019a85e0-1111-7111-8111-111111111115",
          productId,
          scopes: ["catalog:read"],
          status: "active",
          revokedAt: null,
          expiresAt: null,
          lastUsedAt: new Date(),
          product: { status: "active" },
        }),
        updateMany: async () => ({}),
      },
      product: {
        findUnique: async () => ({
          id: productId,
          code: "app_a",
          status: "active",
        }),
      },
      plan: {
        findMany: async () => [
          {
            id: planId,
            code: "bundle_pro",
            name: "Bundle Pro",
            kind: "bundle",
            productScope: ["app_a", "app_b"],
            sortOrder: 1,
            display: {},
            versions: [
              {
                id: versionId,
                version: 1,
                creditGrantInterval: "month",
                creditGrantIntervalCount: 1,
                creditGrants: { app_a: "1000", app_b: "5000" },
                trialCreditGrants: { app_a: "100", app_b: "500" },
                entitlements: {
                  app_a: { pro: true },
                  app_b: { secretFeature: true },
                },
                quotas: { app_a: { storage: 10 }, app_b: { storage: 99 } },
                limits: { app_a: [], app_b: [{ max: "10" }] },
                effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
                offers: [],
              },
            ],
          },
        ],
      },
    } as unknown as Database,
    {} as unknown as WalletService,
  );
  const res = await controller.catalogPlans("Bearer secret");
  expect(res.plans).toHaveLength(1);
  expect(res.plans[0]!.activeVersion.creditGrants).toEqual({ app_a: "1000" });
  expect(res.plans[0]!.activeVersion.entitlements).toEqual({
    app_a: { pro: true },
  });
  expect(res.plans[0]!.activeVersion.quotas).toEqual({
    app_a: { storage: 10 },
  });
  expect(res.plans[0]!.activeVersion.limits).toEqual({ app_a: [] });
});

test("S2S catalogCreditPacks handles blank filters and case-insensitive region", async () => {
  const productId = "019a85e0-1111-7111-8111-111111111112";
  const packId = "019a85e0-1111-7111-8111-111111111120";
  let capturedWhere: Record<string, unknown> | undefined;
  const controller = new BillingController(
    {
      productApiKey: {
        findUnique: async () => ({
          id: "019a85e0-1111-7111-8111-111111111115",
          productId,
          scopes: ["catalog:read"],
          status: "active",
          revokedAt: null,
          expiresAt: null,
          lastUsedAt: new Date(),
          product: { status: "active" },
        }),
        updateMany: async () => ({}),
      },
      product: {
        findUnique: async () => ({
          id: productId,
          code: "app_a",
          status: "active",
        }),
      },
      creditPack: {
        findMany: async (args: {
          include: { offers: { where: Record<string, unknown> } };
        }) => {
          capturedWhere = args.include.offers.where;
          return [
            {
              id: packId,
              code: "pack_100",
              creditsMilli: 100000n,
              validityDays: 365,
              display: { title: { ru: "100 кредитов" } },
              offers: [],
            },
          ];
        },
      },
    } as unknown as Database,
    {} as unknown as WalletService,
  );

  const res = await controller.catalogCreditPacks(
    "Bearer secret",
    "",
    "  eu  ",
    "   ",
  );
  expect(res.creditPacks).toHaveLength(1);
  expect(res.creditPacks[0]!.code).toBe("pack_100");
  expect(capturedWhere).toEqual({
    isActive: true,
    region: { equals: "eu", mode: "insensitive" },
  });
});

test("S2S catalogPlans throws PRODUCT_NOT_FOUND when product is missing or disabled", async () => {
  const productId = "019a85e0-1111-7111-8111-111111111112";
  const controller = new BillingController(
    {
      productApiKey: {
        findUnique: async () => ({
          id: "019a85e0-1111-7111-8111-111111111115",
          productId,
          scopes: ["catalog:read"],
          status: "active",
          revokedAt: null,
          expiresAt: null,
          lastUsedAt: new Date(),
          product: { status: "active" },
        }),
        updateMany: async () => ({}),
      },
      product: {
        findUnique: async () => ({
          id: productId,
          code: "app_a",
          status: "disabled",
        }),
      },
    } as unknown as Database,
    {} as unknown as WalletService,
  );

  await expect(controller.catalogPlans("Bearer secret")).rejects.toMatchObject({
    response: { code: "PRODUCT_NOT_FOUND" },
  });
});
