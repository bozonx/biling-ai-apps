import { WalletService } from "../../apps/api/src/wallet.js";
import type { Database } from "../../apps/api/src/database.js";

const PRODUCT_ID = "0193a000-0000-7000-8000-000000000001";
const ACCOUNT_ID = "0193a000-0000-7000-8000-000000000002";
const FEATURE_ID = "0193a000-0000-7000-8000-000000000003";
const MODEL_ID = "0193a000-0000-7000-8000-000000000004";
const RATE_ID = "0193a000-0000-7000-8000-000000000005";
const PRICE_ID = "0193a000-0000-7000-8000-000000000006";
const MARKUP_ID = "0193a000-0000-7000-8000-000000000007";
const HOLD_ID = "0193a000-0000-7000-8000-000000000008";

describe("WalletService accounting fixes", () => {
  test("history() excludes reason='debt' entries from deltaMilli", async () => {
    const ops = [
      {
        id: "op-repay",
        kind: "accrual",
        walletSeq: 3n,
        balanceAfterMilli: 300n,
        debtAfterMilli: 0n,
        createdAt: new Date(),
        ledgerEntries: [
          { amountMilli: 500n, reason: "accrual" },
          { amountMilli: -200n, reason: "debt_repayment" },
          { amountMilli: -200n, reason: "debt" },
        ],
      },
      {
        id: "op-debt-commit",
        kind: "commit",
        walletSeq: 2n,
        balanceAfterMilli: 0n,
        debtAfterMilli: 60n,
        createdAt: new Date(),
        ledgerEntries: [
          { amountMilli: -40n, reason: "consumption" },
          { amountMilli: 60n, reason: "debt" },
        ],
      },
      {
        id: "op-full-repay",
        kind: "grant",
        walletSeq: 1n,
        balanceAfterMilli: 0n,
        debtAfterMilli: 0n,
        createdAt: new Date(),
        ledgerEntries: [
          { amountMilli: 500n, reason: "adjustment" },
          { amountMilli: -500n, reason: "debt_repayment" },
          { amountMilli: -500n, reason: "debt" },
        ],
      },
    ];
    const db = {
      creditOperation: {
        findMany: async () => ops,
      },
      usageEvent: {
        findMany: async () => [{ operationId: "op-debt-commit" }],
      },
    } as unknown as Database;

    const service = new WalletService(db);
    const result = await service.history(ACCOUNT_ID, PRODUCT_ID);
    expect(result.map((r) => r.deltaMilli)).toEqual([300n, -40n, 0n]);
    expect(result.map((r) => r.partialUsage)).toEqual([
      undefined,
      true,
      undefined,
    ]);
  });

  test("dailyUsage() counts consumption and debt-incurred usage while excluding expiry and repayment", async () => {
    const now = new Date();
    const today = now.toISOString().slice(0, 10);
    let capturedWhere: unknown;
    const db = {
      creditLedgerEntry: {
        findMany: async (args: { where: unknown }) => {
          capturedWhere = args.where;
          return [
            {
              operationId: "op-1",
              amountMilli: -40n,
              reason: "consumption",
              createdAt: now,
            },
            {
              operationId: "op-1",
              amountMilli: 60n,
              reason: "debt",
              createdAt: now,
            },
            {
              operationId: "op-2",
              amountMilli: -25n,
              reason: "consumption",
              createdAt: now,
            },
          ];
        },
      },
    } as unknown as Database;

    const service = new WalletService(db);
    const summary = await service.dailyUsage(ACCOUNT_ID, PRODUCT_ID, 7);
    expect(capturedWhere).toEqual(
      expect.objectContaining({
        OR: [
          { reason: "consumption" },
          {
            reason: "debt",
            amountMilli: { gt: 0n },
            usageEventId: { not: null },
          },
        ],
      }),
    );
    expect(summary.totalSpentMilli).toBe(125n);
    const todayPoint = summary.points.find((p) => p.date === today);
    expect(todayPoint).toEqual({
      date: today,
      spentMilli: 125n,
      operationsCount: 2,
    });
  });

  test("grant() repays existing debt partially and fully using applyCreditGrant", async () => {
    const runGrant = async (initialDebt: bigint, grantAmount: string) => {
      const createdOps: Array<Record<string, unknown>> = [];
      const createdBuckets: Array<Record<string, unknown>> = [];
      const ledgerEntries: Array<Record<string, unknown>> = [];
      const walletUpdates: Array<Record<string, unknown>> = [];

      const tx = {
        billingAccount: {
          findUnique: async () => ({ id: ACCOUNT_ID, status: "active" }),
          findUniqueOrThrow: async () => ({ id: ACCOUNT_ID, status: "active" }),
        },
        product: {
          findUnique: async () => ({
            id: PRODUCT_ID,
            code: "tyco",
            status: "active",
            settings: {},
          }),
          findUniqueOrThrow: async () => ({
            id: PRODUCT_ID,
            code: "tyco",
            status: "active",
            settings: {},
          }),
        },
        creditWallet: {
          upsert: async () => ({}),
          findUniqueOrThrow: async () => ({
            accountId: ACCOUNT_ID,
            productId: PRODUCT_ID,
            balanceMilli: 0n,
            heldMilli: 0n,
            debtMilli: initialDebt,
            lastOperationSeq: 5n,
            nextExpiryAt: null,
            nextAccrualAt: null,
          }),
          update: async (args: { data: Record<string, unknown> }) => {
            walletUpdates.push(args.data);
            return {};
          },
        },
        creditBucket: {
          findMany: async () => [],
          findFirst: async () => null,
          create: async (args: { data: Record<string, unknown> }) => {
            createdBuckets.push(args.data);
            return { id: "bucket-1", ...args.data };
          },
        },
        planGrant: { findMany: async () => [] },
        subscription: { findMany: async () => [] },
        creditOperation: {
          findUnique: async () => null,
          create: async (args: { data: Record<string, unknown> }) => {
            createdOps.push(args.data);
            return { id: "op-1", ...args.data };
          },
        },
        creditRateVersion: {
          findFirst: async () => ({ id: RATE_ID }),
        },
        creditLedgerEntry: {
          create: async (args: { data: Record<string, unknown> }) => {
            ledgerEntries.push(args.data);
            return args.data;
          },
          createMany: async (args: {
            data: Array<Record<string, unknown>>;
          }) => {
            ledgerEntries.push(...args.data);
            return { count: args.data.length };
          },
        },
        $queryRaw: async () => [],
      };

      const service = new WalletService({
        $transaction: async <T>(fn: (client: typeof tx) => Promise<T>) =>
          fn(tx),
      } as unknown as Database);

      await service.grant(PRODUCT_ID, "grant-key", {
        accountId: ACCOUNT_ID,
        amountMilli: grantAmount,
        creditRateVersionId: RATE_ID,
      });

      return { createdOps, createdBuckets, ledgerEntries, walletUpdates };
    };

    const partial = await runGrant(250n, "100");
    expect(partial.createdOps[0]).toMatchObject({
      balanceAfterMilli: 0n,
      debtAfterMilli: 150n,
    });
    expect(partial.createdBuckets[0]).toMatchObject({
      grantedMilli: 100n,
      remainingMilli: 0n,
    });
    expect(partial.ledgerEntries).toEqual([
      expect.objectContaining({ amountMilli: 100n, reason: "adjustment" }),
      expect.objectContaining({ amountMilli: -100n, reason: "debt_repayment" }),
      expect.objectContaining({ amountMilli: -100n, reason: "debt" }),
    ]);
    expect(partial.walletUpdates[0]).toMatchObject({
      balanceMilli: { increment: 0n },
      debtMilli: { decrement: 100n },
    });

    const full = await runGrant(100n, "250");
    expect(full.createdOps[0]).toMatchObject({
      balanceAfterMilli: 150n,
      debtAfterMilli: 0n,
    });
    expect(full.createdBuckets[0]).toMatchObject({
      grantedMilli: 250n,
      remainingMilli: 150n,
    });
    expect(full.walletUpdates[0]).toMatchObject({
      balanceMilli: { increment: 150n },
      debtMilli: { decrement: 100n },
    });
  });

  test("extendHold() extends cost_nanos limits even when deltaMilli is 0 and enforces LIMIT_EXCEEDED", async () => {
    const makeExtendDb = (maxCostNanos: bigint) => {
      const holdState = {
        id: HOLD_ID,
        productId: PRODUCT_ID,
        accountId: ACCOUNT_ID,
        featureId: FEATURE_ID,
        modelId: MODEL_ID,
        actorId: null,
        modelPriceVersionId: PRICE_ID,
        creditRateVersionId: RATE_ID,
        markupPolicyVersionId: MARKUP_ID,
        status: "open",
        amountMilli: 100n, // equals minChargeMilli
        estimatedCostNanos: 1_000n,
        limitReservations: [
          {
            scopeKey: "policy:0193a000-0000-7000-8000-000000000099",
            windowStart: "2026-01-01T00:00:00.000Z",
            meter: "cost_nanos",
            amount: "1000",
          },
        ],
        createdAt: new Date("2026-01-01T00:00:00Z"),
        expiresAt: new Date(Date.now() + 60_000),
      };
      const holdUpdates: Array<Record<string, unknown>> = [];
      const walletUpdates: Array<Record<string, unknown>> = [];
      const limitUpdates: Array<Record<string, unknown>> = [];
      const tx = {
        billingAccount: {
          findUnique: async () => ({ id: ACCOUNT_ID, status: "active" }),
          findUniqueOrThrow: async () => ({ id: ACCOUNT_ID, status: "active" }),
        },
        product: {
          findUnique: async () => ({
            id: PRODUCT_ID,
            code: "tyco",
            status: "active",
            settings: {},
          }),
          findUniqueOrThrow: async () => ({
            id: PRODUCT_ID,
            code: "tyco",
            status: "active",
            settings: {},
          }),
        },
        productEntitlementKey: { findMany: async () => [] },
        entitlementOverride: { findMany: async () => [] },
        limitOverride: { findMany: async () => [] },
        planGrant: { findMany: async () => [] },
        subscription: { findMany: async () => [] },
        productFeature: {
          findUnique: async () => ({
            id: FEATURE_ID,
            key: "chat",
            defaultHoldTtlSec: 300,
          }),
        },
        limitPolicy: {
          findMany: async () => [
            {
              id: "0193a000-0000-7000-8000-000000000099",
              scope: "product",
              window: "day",
              meter: "cost_nanos",
              max: maxCostNanos,
            },
          ],
        },
        limitUsageWindow: {
          findUnique: async () => ({
            consumed: 0n,
            reserved: 1_000n,
            windowEnd: new Date("2027-01-03T00:00:00Z"),
          }),
          update: async (args: { data: Record<string, unknown> }) => {
            limitUpdates.push(args.data);
            return {};
          },
        },
        creditHold: {
          findFirst: async () => holdState,
          findUniqueOrThrow: async () => holdState,
          update: async (args: { data: Record<string, unknown> }) => {
            holdUpdates.push(args.data);
            return { ...holdState, ...args.data };
          },
        },
        creditWallet: {
          upsert: async () => ({}),
          findUniqueOrThrow: async () => ({
            accountId: ACCOUNT_ID,
            productId: PRODUCT_ID,
            balanceMilli: 5000n,
            heldMilli: 100n,
            debtMilli: 0n,
            nextExpiryAt: null,
            nextAccrualAt: null,
          }),
          update: async (args: { data: Record<string, unknown> }) => {
            walletUpdates.push(args.data);
            return {};
          },
        },
        creditBucket: {
          findMany: async () => [],
          findFirst: async () => null,
        },
        aiModel: {
          findUniqueOrThrow: async () => ({
            id: MODEL_ID,
            provider: "google",
            model: "gemini-2.5-flash",
          }),
        },
        modelPriceVersion: {
          findFirst: async () => ({
            id: PRICE_ID,
            items: [
              {
                meter: "input_tokens",
                unitNanos: 1_000n,
                per: 1n,
                minBillableUnits: null,
                tier: null,
              },
            ],
          }),
        },
        creditRateVersion: {
          findFirst: async () => ({
            id: RATE_ID,
            creditValueMicros: 1_000n,
          }),
        },
        markupPolicyVersion: {
          findFirst: async () => ({
            id: MARKUP_ID,
            tiers: [{ fromCostNanos: "0", multiplierBps: 10000 }],
            minChargeMilli: 100n,
          }),
        },
        $queryRaw: async () => [],
      };
      return {
        service: new WalletService({
          $transaction: async <T>(fn: (client: typeof tx) => Promise<T>) =>
            fn(tx),
        } as unknown as Database),
        holdUpdates,
        walletUpdates,
        limitUpdates,
      };
    };

    // input_tokens: 5 -> cost 5000 nanos, credits still capped at minChargeMilli=100n (deltaMilli=0, deltaCostNanos=4000)
    const ok = makeExtendDb(10_000n);
    await ok.service.extendHold(PRODUCT_ID, HOLD_ID, 300, {
      input_tokens: "5",
    });
    expect(ok.walletUpdates).toHaveLength(0);
    expect(ok.limitUpdates).toEqual([{ reserved: { increment: 4_000n } }]);
    expect(ok.holdUpdates[0]).toEqual(
      expect.objectContaining({
        estimatedCostNanos: 5_000n,
        limitReservations: [expect.objectContaining({ amount: "5000" })],
      }),
    );

    const limited = makeExtendDb(4_000n);
    await expect(
      limited.service.extendHold(PRODUCT_ID, HOLD_ID, 300, {
        input_tokens: "5",
      }),
    ).rejects.toMatchObject({ status: 429 });
    expect(limited.limitUpdates).toHaveLength(0);
  });

  test("authorizeByok() locks BillingAccount FOR UPDATE before checking request limits", async () => {
    const rawSql: string[] = [];
    const limitWindowUpdates: Array<Record<string, unknown>> = [];
    const tx = {
      billingAccount: {
        findUnique: async () => ({ id: ACCOUNT_ID, status: "active" }),
      },
      product: {
        findUnique: async () => ({
          id: PRODUCT_ID,
          code: "tyco",
          status: "active",
          settings: {},
        }),
      },
      productFeature: {
        findFirst: async () => ({
          id: FEATURE_ID,
          key: "llm.chat",
          defaultModelId: MODEL_ID,
          requires: {},
        }),
      },
      productAiModel: {
        findUnique: async () => ({
          isActive: true,
          requires: {},
          aiModel: {
            id: MODEL_ID,
            provider: "openai",
            model: "gpt-4o-mini",
            variant: "standard",
            kind: "llm",
            status: "active",
          },
        }),
      },
      productEntitlementKey: {
        findMany: async () => [
          {
            key: "byok.allowed",
            type: "bool",
            merge: "or",
            enumValues: [],
            keepOnReadOnly: false,
          },
        ],
      },
      entitlementOverride: {
        findMany: async () => [{ key: "byok.allowed", value: true }],
      },
      limitOverride: { findMany: async () => [] },
      planGrant: { findMany: async () => [] },
      subscription: { findMany: async () => [] },
      limitPolicy: { findMany: async () => [] },
      limitUsageWindow: {
        upsert: async () => ({ consumed: 0n, reserved: 0n }),
        update: async (args: { data: Record<string, unknown> }) => {
          limitWindowUpdates.push(args.data);
          return {};
        },
      },
      $queryRaw: async (strings: TemplateStringsArray) => {
        rawSql.push(strings.join("?"));
        return [];
      },
    };

    const service = new WalletService({
      $transaction: async <T>(fn: (client: typeof tx) => Promise<T>) => fn(tx),
    } as unknown as Database);

    const res = await service.authorizeByok(PRODUCT_ID, {
      accountId: ACCOUNT_ID,
      featureId: FEATURE_ID,
    });
    expect(res.allowed).toBe(true);
    expect(
      rawSql.some(
        (s) => s.includes('FROM "BillingAccount"') && s.includes("FOR UPDATE"),
      ),
    ).toBe(true);
  });

  test("maintainWallets() isolates per-wallet failures and continues processing", async () => {
    const db = {
      creditWallet: {
        findMany: async () => [
          { accountId: "acc-1", productId: PRODUCT_ID },
          { accountId: "acc-2", productId: PRODUCT_ID },
        ],
      },
    } as unknown as Database;
    const service = new WalletService(db);
    const calls: Array<[string, string]> = [];
    service.balance = async (accountId: string, productId: string) => {
      calls.push([accountId, productId]);
      if (accountId === "acc-1") {
        throw new Error("broken plan config");
      }
      return {} as never;
    };

    await expect(service.maintainWallets()).resolves.toBeUndefined();
    expect(calls).toEqual([
      ["acc-1", PRODUCT_ID],
      ["acc-2", PRODUCT_ID],
    ]);
  });

  test("cleanupExpiredKeysAndWindows() deletes stale UsageEventKey and LimitUsageWindow rows", async () => {
    const usageCalls: unknown[] = [];
    const limitCalls: unknown[] = [];
    const db = {
      usageEventKey: {
        deleteMany: async (args: unknown) => {
          usageCalls.push(args);
          return { count: 2 };
        },
      },
      limitUsageWindow: {
        deleteMany: async (args: unknown) => {
          limitCalls.push(args);
          return { count: 3 };
        },
      },
    } as unknown as Database;

    const service = new WalletService(db);
    await service.cleanupExpiredKeysAndWindows();
    expect(usageCalls).toEqual([
      { where: { createdAt: { lt: expect.any(Date) } } },
    ]);
    expect(limitCalls).toEqual([
      { where: { windowEnd: { lt: expect.any(Date) }, reserved: 0n } },
    ]);
  });
});
