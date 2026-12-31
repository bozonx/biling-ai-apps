import {
  accrualBoundary,
  applyCreditGrant,
} from "../../packages/core/src/index.js";
import { accrueGrants } from "../../apps/api/src/accrual.js";

it("clamps monthly boundaries without moving the original anchor", () => {
  const anchor = new Date("2024-01-31T12:00:00Z");
  expect(accrualBoundary(anchor, "month", 1, 1).toISOString()).toBe(
    "2024-02-29T12:00:00.000Z",
  );
  expect(accrualBoundary(anchor, "month", 1, 2).toISOString()).toBe(
    "2024-03-31T12:00:00.000Z",
  );
});

it("repays debt before exposing grant credits", () => {
  expect(applyCreditGrant(100n, 150n)).toEqual({
    repayment: 100n,
    available: 0n,
  });
  expect(applyCreditGrant(150n, 100n)).toEqual({
    repayment: 100n,
    available: 50n,
  });
  expect(() => applyCreditGrant(1n, -1n)).toThrow(RangeError);
});

it("accrueGrants only grants delta when plan version changes within the same period", async () => {
  const now = new Date();
  const startsAt = new Date(now.getTime() - 1000);
  const endsAt = new Date(now.getTime() + 20 * 86_400_000);
  const createdBuckets: Array<Record<string, unknown>> = [];
  const tx = {
    product: {
      findUniqueOrThrow: async () => ({
        id: "prod-1",
        code: "tyco",
        status: "active",
      }),
    },
    billingAccount: {
      findUniqueOrThrow: async () => ({
        id: "acc-1",
        status: "active",
      }),
    },
    planGrant: {
      findMany: async () => [
        {
          id: "grant-1",
          accountId: "acc-1",
          productId: "prod-1",
          planId: "plan-1",
          planVersionId: "pv-2",
          startsAt,
          endsAt,
          planVersion: {
            id: "pv-2",
            publishedAt: startsAt,
            revokedAt: null,
            effectiveFrom: startsAt,
            creditGrantInterval: "month",
            creditGrantIntervalCount: 1,
            creditGrants: { tyco: "1000" },
            trialCreditGrants: {},
            plan: { productScope: ["tyco"] },
          },
        },
      ],
    },
    subscription: { findMany: async () => [] },
    creditOperation: {
      findUnique: async () => null,
      create: async (args: { data: Record<string, unknown> }) => ({
        id: "op-new",
        ...args.data,
      }),
    },
    creditBucket: {
      findMany: async () => [{ grantedMilli: 400n }],
      create: async (args: { data: Record<string, unknown> }) => {
        createdBuckets.push(args.data);
        return { id: "bucket-new", ...args.data };
      },
    },
    creditRateVersion: { findFirst: async () => ({ id: "rate-1" }) },
    creditWallet: {
      findUniqueOrThrow: async () => ({
        balanceMilli: 400n,
        debtMilli: 0n,
        lastOperationSeq: 1n,
        nextAccrualAt: null,
      }),
      update: async () => ({}),
    },
    creditLedgerEntry: {
      create: async () => ({}),
      createMany: async () => ({}),
    },
  };

  const result = await accrueGrants(tx as never, "acc-1", "prod-1");
  expect(result).toEqual({ accrued: true });
  expect(createdBuckets).toHaveLength(1);
  // Prorated amount for 10 days out of a month minus alreadyGranted 400n should be strictly less than the full new version amount
  const granted = createdBuckets[0]!.grantedMilli as bigint;
  expect(granted).toBeGreaterThan(0n);
  expect(granted).toBeLessThan(1000n);
});

it("accrueGrants skips refunded subscriptions and accrues trialCreditGrants for trialing subscriptions", async () => {
  const now = new Date();
  const periodStart = new Date(now.getTime() - 1000);
  const periodEnd = new Date(now.getTime() + 7 * 86_400_000);
  const createdBuckets: Array<Record<string, unknown>> = [];
  const tx = {
    product: {
      findUniqueOrThrow: async () => ({
        id: "prod-1",
        code: "tyco",
        status: "active",
      }),
    },
    billingAccount: {
      findUniqueOrThrow: async () => ({
        id: "acc-1",
        status: "active",
      }),
    },
    planGrant: { findMany: async () => [] },
    subscription: {
      findMany: async () => [
        {
          id: "sub-refunded",
          status: "active",
          planVersionId: "pv-1",
          currentPeriodStart: periodStart,
          currentPeriodEnd: periodEnd,
          trialEndsAt: null,
          quantity: 1,
          planVersion: {
            id: "pv-1",
            publishedAt: periodStart,
            revokedAt: null,
            effectiveFrom: periodStart,
            creditGrantInterval: "month",
            creditGrantIntervalCount: 1,
            creditGrants: { tyco: "500" },
            trialCreditGrants: {},
            plan: { productScope: ["tyco"] },
          },
          payments: [
            {
              accountId: "acc-1",
              planVersionId: "pv-1",
              grossMicros: 1000n,
              refundedMicros: 1000n,
              periodStart,
              periodEnd,
            },
          ],
        },
        {
          id: "sub-trial",
          status: "trialing",
          planVersionId: "pv-1",
          currentPeriodStart: periodStart,
          currentPeriodEnd: periodEnd,
          trialEndsAt: periodEnd,
          quantity: 2,
          planVersion: {
            id: "pv-1",
            publishedAt: periodStart,
            revokedAt: null,
            effectiveFrom: periodStart,
            creditGrantInterval: "month",
            creditGrantIntervalCount: 1,
            creditGrants: { tyco: "500" },
            trialCreditGrants: { tyco: "100" },
            plan: { productScope: ["tyco"] },
          },
          payments: [],
        },
      ],
    },
    creditOperation: {
      findUnique: async () => null,
      create: async (args: { data: Record<string, unknown> }) => ({
        id: "op-trial",
        ...args.data,
      }),
    },
    creditBucket: {
      findMany: async () => [],
      create: async (args: { data: Record<string, unknown> }) => {
        createdBuckets.push(args.data);
        return { id: "bucket-trial", ...args.data };
      },
    },
    creditRateVersion: { findFirst: async () => ({ id: "rate-1" }) },
    creditWallet: {
      findUniqueOrThrow: async () => ({
        balanceMilli: 0n,
        debtMilli: 0n,
        lastOperationSeq: 0n,
        nextAccrualAt: null,
      }),
      update: async () => ({}),
    },
    creditLedgerEntry: {
      create: async () => ({}),
      createMany: async () => ({}),
    },
  };

  const result = await accrueGrants(tx as never, "acc-1", "prod-1");
  expect(result).toEqual({ accrued: true });
  expect(createdBuckets).toHaveLength(1);
  expect(createdBuckets[0]).toMatchObject({
    kind: "trial",
    sourceId: "sub-trial",
    grantedMilli: 200n,
  });
});

it("accrueGrants deducts debt from accrual under default carry_over policy", async () => {
  const now = new Date();
  const startsAt = new Date(now.getTime() - 1000);
  const endsAt = new Date(now.getTime() + 30 * 86_400_000);
  const createdBuckets: Array<Record<string, unknown>> = [];
  const createdOperations: Array<Record<string, unknown>> = [];
  const walletUpdates: Array<Record<string, unknown>> = [];
  const tx = {
    product: {
      findUniqueOrThrow: async () => ({
        id: "prod-1",
        code: "tyco",
        status: "active",
        settings: {},
      }),
    },
    billingAccount: {
      findUniqueOrThrow: async () => ({
        id: "acc-1",
        status: "active",
      }),
    },
    planGrant: {
      findMany: async () => [
        {
          id: "grant-1",
          accountId: "acc-1",
          productId: "prod-1",
          planId: "plan-1",
          planVersionId: "pv-1",
          startsAt,
          endsAt,
          planVersion: {
            id: "pv-1",
            publishedAt: startsAt,
            revokedAt: null,
            effectiveFrom: startsAt,
            creditGrantInterval: "month",
            creditGrantIntervalCount: 1,
            creditGrants: { tyco: "1000" },
            trialCreditGrants: {},
            plan: { productScope: ["tyco"] },
          },
        },
      ],
    },
    subscription: { findMany: async () => [] },
    creditOperation: {
      findUnique: async () => null,
      create: async (args: { data: Record<string, unknown> }) => {
        createdOperations.push(args.data);
        return { id: `op-${createdOperations.length}`, ...args.data };
      },
    },
    creditBucket: {
      findMany: async () => [],
      create: async (args: { data: Record<string, unknown> }) => {
        createdBuckets.push(args.data);
        return { id: "bucket-1", ...args.data };
      },
    },
    creditRateVersion: { findFirst: async () => ({ id: "rate-1" }) },
    creditWallet: {
      findUniqueOrThrow: async () => ({
        balanceMilli: 0n,
        debtMilli: 250n,
        lastOperationSeq: 5n,
        nextAccrualAt: null,
      }),
      update: async (args: { data: Record<string, unknown> }) => {
        walletUpdates.push(args.data);
        return {};
      },
    },
    creditLedgerEntry: {
      create: async () => ({}),
      createMany: async () => ({}),
    },
  };

  const result = await accrueGrants(tx as never, "acc-1", "prod-1");
  expect(result).toEqual({ accrued: true });
  expect(createdOperations).toHaveLength(1);
  expect(createdOperations[0]).toMatchObject({
    kind: "accrual",
    walletSeq: 6n,
    debtAfterMilli: 0n,
  });
  expect(createdBuckets).toHaveLength(1);
  expect(createdBuckets[0]!.remainingMilli).toBe(
    (createdBuckets[0]!.grantedMilli as bigint) - 250n,
  );
  expect(walletUpdates[0]).toMatchObject({
    debtMilli: { decrement: 250n },
  });
});

it("accrueGrants forgives debt before accrual when debtPolicy is forgive_on_renewal", async () => {
  const now = new Date();
  const startsAt = new Date(now.getTime() - 1000);
  const endsAt = new Date(now.getTime() + 30 * 86_400_000);
  const createdBuckets: Array<Record<string, unknown>> = [];
  const createdOperations: Array<Record<string, unknown>> = [];
  const createdLedger: Array<Record<string, unknown>> = [];
  const walletState = {
    balanceMilli: 0n,
    debtMilli: 250n,
    lastOperationSeq: 5n,
    nextAccrualAt: null as Date | null,
  };
  const tx = {
    product: {
      findUniqueOrThrow: async () => ({
        id: "prod-1",
        code: "tyco",
        status: "active",
        settings: { debtPolicy: "forgive_on_renewal" },
      }),
    },
    billingAccount: {
      findUniqueOrThrow: async () => ({
        id: "acc-1",
        status: "active",
      }),
    },
    planGrant: {
      findMany: async () => [
        {
          id: "grant-1",
          accountId: "acc-1",
          productId: "prod-1",
          planId: "plan-1",
          planVersionId: "pv-1",
          startsAt,
          endsAt,
          planVersion: {
            id: "pv-1",
            publishedAt: startsAt,
            revokedAt: null,
            effectiveFrom: startsAt,
            creditGrantInterval: "month",
            creditGrantIntervalCount: 1,
            creditGrants: { tyco: "1000" },
            trialCreditGrants: {},
            plan: { productScope: ["tyco"] },
          },
        },
      ],
    },
    subscription: { findMany: async () => [] },
    creditOperation: {
      findUnique: async () => null,
      create: async (args: { data: Record<string, unknown> }) => {
        createdOperations.push(args.data);
        return { id: `op-${createdOperations.length}`, ...args.data };
      },
    },
    creditBucket: {
      findMany: async () => [],
      create: async (args: { data: Record<string, unknown> }) => {
        createdBuckets.push(args.data);
        return { id: "bucket-1", ...args.data };
      },
    },
    creditRateVersion: { findFirst: async () => ({ id: "rate-1" }) },
    creditWallet: {
      findUniqueOrThrow: async () => ({ ...walletState }),
      update: async (args: { data: Record<string, unknown> }) => {
        if (typeof args.data.debtMilli === "bigint") {
          walletState.debtMilli = args.data.debtMilli;
        }
        if (
          args.data.lastOperationSeq &&
          typeof args.data.lastOperationSeq === "object"
        ) {
          walletState.lastOperationSeq += BigInt(
            (args.data.lastOperationSeq as { increment: number }).increment,
          );
        }
        return { ...walletState };
      },
    },
    creditLedgerEntry: {
      create: async (args: { data: Record<string, unknown> }) => {
        createdLedger.push(args.data);
        return {};
      },
      createMany: async () => ({}),
    },
  };

  const result = await accrueGrants(tx as never, "acc-1", "prod-1");
  expect(result).toEqual({ accrued: true });
  expect(createdOperations).toHaveLength(2);
  expect(createdOperations[0]).toMatchObject({
    kind: "adjustment",
    walletSeq: 6n,
    debtAfterMilli: 0n,
  });
  expect(createdOperations[1]).toMatchObject({
    kind: "accrual",
    walletSeq: 7n,
    debtAfterMilli: 0n,
  });
  expect(createdLedger[0]).toMatchObject({
    reason: "debt",
    amountMilli: -250n,
  });
  expect(createdLedger[0]!.bucketId).toBeUndefined();
  expect(createdBuckets).toHaveLength(1);
  expect(createdBuckets[0]!.remainingMilli).toBe(
    createdBuckets[0]!.grantedMilli,
  );
});
