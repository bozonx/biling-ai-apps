import { WalletService } from "../../apps/api/src/wallet.js";
import type { Database } from "../../apps/api/src/database.js";

function createFakeDb(options?: {
  welcomeGrant?: {
    creditsMilli: string | number;
    validityDays?: number | null;
  };
  defaultPlanId?: string;
}) {
  const productId = "0193a000-0000-7000-8000-000000000001";
  const accountId = "0193a000-0000-7000-8000-000000000022";
  const planId =
    options?.defaultPlanId ?? "0193a000-0000-7000-8000-000000000031";
  const rateId = "0193a000-0000-7000-8000-000000000003";
  const featureId = "0193a000-0000-7000-8000-000000000005";
  const modelId = "0193a000-0000-7000-8000-000000000050";
  const priceVersionId = "0193a000-0000-7000-8000-000000000051";
  const markupId = "0193a000-0000-7000-8000-000000000006";

  const state = {
    product: {
      id: productId,
      code: "tyco",
      status: "active",
      settings: {
        defaultPlanId: planId,
        ...(options?.welcomeGrant
          ? { welcomeGrant: options.welcomeGrant }
          : {}),
      },
    },
    account: {
      id: accountId,
      status: "active",
    },
    wallet: null as {
      accountId: string;
      productId: string;
      balanceMilli: bigint;
      heldMilli: bigint;
      debtMilli: bigint;
      lastOperationSeq: bigint;
      version: number;
      nextAccrualAt: Date | null;
      nextExpiryAt: Date | null;
    } | null,
    planGrants: [] as Array<{
      id: string;
      accountId: string;
      productId: string;
      planId: string | null;
      planVersionId: string | null;
      source: string;
      idempotencyKey: string;
      startsAt: Date;
      endsAt: Date | null;
      status: string;
      planVersion: null;
    }>,
    operations: new Map<
      string,
      {
        id: string;
        accountId: string;
        productId: string;
        kind: string;
        operationKey: string;
        walletSeq: bigint;
        balanceAfterMilli: bigint;
        debtAfterMilli: bigint;
        meta?: unknown;
      }
    >(),
    buckets: [] as Array<{
      id: string;
      accountId: string;
      productId: string;
      kind: string;
      grantedMilli: bigint;
      remainingMilli: bigint;
      expiresAt: Date | null;
      expiredAt: Date | null;
      creditRateVersionId: string;
      sourceType: string;
      sourceId: string;
      operationId: string;
    }>,
    ledgerEntries: [] as Array<{
      accountId: string;
      productId: string;
      operationId: string;
      bucketId?: string;
      amountMilli: bigint;
      reason: string;
    }>,
    holds: new Map<string, Record<string, unknown>>(),
    lockCalls: 0,
  };

  let seq = 1;
  const nextId = (prefix: string) => `${prefix}-${seq++}`;

  const freePlanVersion = {
    id: "0193a000-0000-7000-8000-000000000061",
    planId,
    version: 1,
    publishedAt: new Date("2026-01-01T00:00:00Z"),
    revokedAt: null,
    effectiveFrom: new Date("2026-01-01T00:00:00Z"),
    effectiveTo: null,
    creditGrantInterval: "month",
    creditGrantIntervalCount: 1,
    creditGrants: { tyco: 0 },
    trialCreditGrants: {},
    entitlements: {
      tyco: {
        "ai.enabled": true,
        "ai.model_tier": "top",
        "stt.live": true,
        "byok.allowed": true,
        "sync.enabled": false,
      },
    },
    limits: { tyco: [] },
    plan: {
      id: planId,
      code: "tyco-free",
      kind: "base",
      productScope: ["tyco"],
    },
  };

  const entitlementKeys = [
    {
      key: "ai.enabled",
      type: "bool",
      merge: "or",
      enumValues: [],
      keepOnReadOnly: false,
    },
    {
      key: "ai.model_tier",
      type: "enum",
      merge: "max",
      enumValues: ["basic", "pro", "top"],
      keepOnReadOnly: false,
    },
    {
      key: "stt.live",
      type: "bool",
      merge: "or",
      enumValues: [],
      keepOnReadOnly: false,
    },
    {
      key: "byok.allowed",
      type: "bool",
      merge: "or",
      enumValues: [],
      keepOnReadOnly: false,
    },
    {
      key: "sync.enabled",
      type: "bool",
      merge: "or",
      enumValues: [],
      keepOnReadOnly: false,
    },
  ];

  const tx = {
    async $queryRaw() {
      state.lockCalls += 1;
      return [];
    },
    product: {
      async findUnique() {
        return state.product;
      },
      async findUniqueOrThrow() {
        return state.product;
      },
    },
    billingAccount: {
      async findUnique() {
        return state.account;
      },
      async findUniqueOrThrow() {
        return state.account;
      },
    },
    plan: {
      async findUnique({ where }: { where: { id: string } }) {
        return where.id === planId
          ? { id: planId, productScope: ["tyco"] }
          : null;
      },
    },
    planVersion: {
      async findFirst({ where }: { where: { planId: string } }) {
        return where.planId === planId ? freePlanVersion : null;
      },
    },
    planGrant: {
      async findUnique({
        where,
      }: {
        where: {
          productId_idempotencyKey: {
            productId: string;
            idempotencyKey: string;
          };
        };
      }) {
        return (
          state.planGrants.find(
            (g) =>
              g.productId === where.productId_idempotencyKey.productId &&
              g.idempotencyKey ===
                where.productId_idempotencyKey.idempotencyKey,
          ) ?? null
        );
      },
      async findMany() {
        return state.planGrants;
      },
      async create({ data }: { data: Record<string, unknown> }) {
        const created = {
          id: nextId("grant"),
          accountId: data.accountId as string,
          productId: data.productId as string,
          planId: (data.planId as string | null) ?? null,
          planVersionId: (data.planVersionId as string | null) ?? null,
          source: data.source as string,
          idempotencyKey: data.idempotencyKey as string,
          startsAt: data.startsAt as Date,
          endsAt: null,
          status: data.status as string,
          planVersion: null,
        };
        state.planGrants.push(created);
        return created;
      },
    },
    subscription: {
      async findMany() {
        return [];
      },
    },
    productEntitlementKey: {
      async findMany() {
        return entitlementKeys;
      },
    },
    entitlementOverride: {
      async findMany() {
        return [];
      },
    },
    limitOverride: {
      async findMany() {
        return [];
      },
    },
    limitPolicy: {
      async findMany() {
        return [];
      },
    },
    creditRateVersion: {
      async findFirst() {
        return {
          id: rateId,
          productId,
          version: 1,
          creditValueMicros: 10_000n,
          effectiveFrom: new Date("2026-01-01T00:00:00Z"),
          publishedAt: new Date("2026-01-01T00:00:00Z"),
        };
      },
    },
    markupPolicyVersion: {
      async findFirst() {
        return {
          id: markupId,
          productId,
          version: 1,
          tiers: [{ fromCostNanos: "0", multiplierBps: 15000 }],
          effectiveFrom: new Date("2026-01-01T00:00:00Z"),
          publishedAt: new Date("2026-01-01T00:00:00Z"),
        };
      },
    },
    modelPriceVersion: {
      async findFirst() {
        return {
          id: priceVersionId,
          modelId,
          version: 1,
          effectiveFrom: new Date("2026-01-01T00:00:00Z"),
          publishedAt: new Date("2026-01-01T00:00:00Z"),
          items: [
            { meter: "input_tokens", unitNanos: 300_000_000n, per: 1_000_000n },
            {
              meter: "output_tokens",
              unitNanos: 2_500_000_000n,
              per: 1_000_000n,
            },
          ],
        };
      },
    },
    productFeature: {
      async findFirst() {
        return {
          id: featureId,
          productId,
          key: "llm.chat",
          requires: { "ai.enabled": true },
          pricing: "metered",
          status: "active",
          defaultModelId: modelId,
        };
      },
    },
    aiModel: {
      async findUniqueOrThrow() {
        return {
          id: modelId,
          provider: "google",
          model: "gemini-2.5-flash",
          variant: "standard",
          kind: "llm",
          status: "active",
        };
      },
    },
    productAiModel: {
      async findUnique() {
        return {
          productId,
          modelId,
          isActive: true,
          requires: {},
          aiModel: {
            id: modelId,
            provider: "google",
            model: "gemini-2.5-flash",
            variant: "standard",
            kind: "llm",
            status: "active",
          },
        };
      },
    },
    creditWallet: {
      async upsert() {
        if (!state.wallet) {
          state.wallet = {
            accountId,
            productId,
            balanceMilli: 0n,
            heldMilli: 0n,
            debtMilli: 0n,
            lastOperationSeq: 0n,
            version: 0,
            nextAccrualAt: null,
            nextExpiryAt: null,
          };
        }
        return state.wallet;
      },
      async findUniqueOrThrow() {
        if (!state.wallet) throw new Error("Wallet missing");
        return { ...state.wallet };
      },
      async update({ data }: { data: Record<string, unknown> }) {
        if (!state.wallet) throw new Error("Wallet missing");
        const bal = data.balanceMilli as
          { increment?: bigint; decrement?: bigint } | undefined;
        if (bal?.increment !== undefined)
          state.wallet.balanceMilli += bal.increment;
        if (bal?.decrement !== undefined)
          state.wallet.balanceMilli -= bal.decrement;
        const held = data.heldMilli as
          { increment?: bigint; decrement?: bigint } | undefined;
        if (held?.increment !== undefined)
          state.wallet.heldMilli += held.increment;
        if (held?.decrement !== undefined)
          state.wallet.heldMilli -= held.decrement;
        const debt = data.debtMilli as { decrement?: bigint } | undefined;
        if (debt?.decrement !== undefined)
          state.wallet.debtMilli -= debt.decrement;
        const seqUpdate = data.lastOperationSeq as
          { increment?: number } | undefined;
        if (seqUpdate?.increment !== undefined) {
          state.wallet.lastOperationSeq += BigInt(seqUpdate.increment);
        }
        const versionUpdate = data.version as
          { increment?: number } | undefined;
        if (versionUpdate?.increment !== undefined) {
          state.wallet.version += versionUpdate.increment;
        }
        if ("nextAccrualAt" in data) {
          state.wallet.nextAccrualAt = data.nextAccrualAt as Date | null;
        }
        if ("nextExpiryAt" in data) {
          state.wallet.nextExpiryAt = data.nextExpiryAt as Date | null;
        }
        return { ...state.wallet };
      },
    },
    creditOperation: {
      async findUnique({
        where,
      }: {
        where: {
          productId_operationKey: { productId: string; operationKey: string };
        };
      }) {
        return (
          state.operations.get(
            `${where.productId_operationKey.productId}:${where.productId_operationKey.operationKey}`,
          ) ?? null
        );
      },
      async create({ data }: { data: Record<string, unknown> }) {
        const created = {
          id: nextId("op"),
          accountId: data.accountId as string,
          productId: data.productId as string,
          kind: data.kind as string,
          operationKey: data.operationKey as string,
          walletSeq: data.walletSeq as bigint,
          balanceAfterMilli: data.balanceAfterMilli as bigint,
          debtAfterMilli: data.debtAfterMilli as bigint,
          meta: data.meta,
        };
        state.operations.set(
          `${created.productId}:${created.operationKey}`,
          created,
        );
        return created;
      },
    },
    creditBucket: {
      async findMany({ where }: { where: Record<string, unknown> }) {
        const now = new Date();
        if ("OR" in where) {
          return state.buckets.filter(
            (b) =>
              b.expiredAt === null &&
              (b.expiresAt === null || b.expiresAt > now),
          );
        }
        if (
          where.expiresAt &&
          typeof where.expiresAt === "object" &&
          "lte" in (where.expiresAt as object)
        ) {
          const cutoff = (where.expiresAt as { lte: Date }).lte;
          return state.buckets.filter(
            (b) =>
              b.expiredAt === null &&
              b.expiresAt !== null &&
              b.expiresAt <= cutoff,
          );
        }
        return state.buckets;
      },
      async findFirst() {
        const active = state.buckets
          .filter(
            (b) =>
              b.expiredAt === null &&
              b.remainingMilli > 0n &&
              b.expiresAt !== null,
          )
          .sort((a, b) => a.expiresAt!.getTime() - b.expiresAt!.getTime());
        return active[0] ?? null;
      },
      async create({ data }: { data: Record<string, unknown> }) {
        const created = {
          id: nextId("bucket"),
          accountId: data.accountId as string,
          productId: data.productId as string,
          kind: data.kind as string,
          grantedMilli: data.grantedMilli as bigint,
          remainingMilli: data.remainingMilli as bigint,
          expiresAt: (data.expiresAt as Date | null) ?? null,
          expiredAt: null,
          creditRateVersionId: data.creditRateVersionId as string,
          sourceType: data.sourceType as string,
          sourceId: data.sourceId as string,
          operationId: data.operationId as string,
        };
        state.buckets.push(created);
        return created;
      },
      async update({
        where,
        data,
      }: {
        where: { id: string };
        data: Record<string, unknown>;
      }) {
        const target = state.buckets.find((b) => b.id === where.id);
        if (!target) throw new Error("Bucket missing");
        if ("remainingMilli" in data)
          target.remainingMilli = data.remainingMilli as bigint;
        if ("expiredAt" in data)
          target.expiredAt = data.expiredAt as Date | null;
        return target;
      },
    },
    creditLedgerEntry: {
      async create({ data }: { data: Record<string, unknown> }) {
        const entry = {
          accountId: data.accountId as string,
          productId: data.productId as string,
          operationId: data.operationId as string,
          bucketId: data.bucketId as string | undefined,
          amountMilli: data.amountMilli as bigint,
          reason: data.reason as string,
        };
        state.ledgerEntries.push(entry);
        return entry;
      },
      async createMany({ data }: { data: Array<Record<string, unknown>> }) {
        for (const item of data) {
          state.ledgerEntries.push({
            accountId: item.accountId as string,
            productId: item.productId as string,
            operationId: item.operationId as string,
            bucketId: item.bucketId as string | undefined,
            amountMilli: item.amountMilli as bigint,
            reason: item.reason as string,
          });
        }
        return { count: data.length };
      },
    },
    creditHold: {
      async findUnique({
        where,
      }: {
        where: {
          productId_idempotencyKey: {
            productId: string;
            idempotencyKey: string;
          };
        };
      }) {
        return (
          state.holds.get(
            `${where.productId_idempotencyKey.productId}:${where.productId_idempotencyKey.idempotencyKey}`,
          ) ?? null
        );
      },
      async create({ data }: { data: Record<string, unknown> }) {
        const hold = { id: nextId("hold"), ...data };
        state.holds.set(`${data.productId}:${data.idempotencyKey}`, hold);
        return hold;
      },
    },
  };

  const db = {
    async $transaction(fn: (client: typeof tx) => Promise<unknown>) {
      return fn(tx);
    },
  } as unknown as Database;

  return { db, state, productId, accountId, featureId, modelId };
}

describe("WalletService welcome grant & default plan initialization", () => {
  it("grants a one-time expiring trial bucket on first balance() and stays idempotent", async () => {
    const { db, state, accountId, productId } = createFakeDb({
      welcomeGrant: { creditsMilli: "100000", validityDays: 90 },
    });
    const service = new WalletService(db);

    const first = await service.balance(accountId, productId);
    expect(first.balanceMilli).toBe(100_000n);
    expect(first.nextExpiryAt).toBeInstanceOf(Date);
    expect(state.buckets).toHaveLength(1);
    expect(state.buckets[0]).toMatchObject({
      kind: "trial",
      grantedMilli: 100_000n,
      remainingMilli: 100_000n,
      sourceType: "promotion",
    });
    expect(state.ledgerEntries).toEqual([
      expect.objectContaining({
        amountMilli: 100_000n,
        reason: "promo",
      }),
    ]);

    // Simulate spending/expiry and calling balance() again — must NOT re-grant.
    state.buckets[0]!.remainingMilli = 0n;
    state.buckets[0]!.expiredAt = new Date();
    state.wallet!.balanceMilli = 0n;

    const second = await service.balance(accountId, productId);
    expect(second.balanceMilli).toBe(0n);
    expect(state.buckets).toHaveLength(1);
    expect(state.operations.size).toBe(1);
  });

  it("attaches defaultPlanId automatically on entitlements() and authorizeByok()", async () => {
    const { db, state, accountId, productId, featureId, modelId } =
      createFakeDb({
        welcomeGrant: { creditsMilli: "100000", validityDays: 90 },
      });
    const service = new WalletService(db);

    const rights = await service.entitlements(accountId, productId);
    expect(rights).toEqual({
      "ai.enabled": true,
      "ai.model_tier": "top",
      "stt.live": true,
      "byok.allowed": true,
      "sync.enabled": false,
    });
    expect(state.planGrants).toHaveLength(1);

    const byok = await service.authorizeByok(productId, {
      accountId,
      featureId,
      modelId,
    });
    expect(byok.allowed).toBe(true);
    expect(state.planGrants).toHaveLength(1);
  });

  it("initializes defaultPlanId and welcomeGrant before checking entitlements in reserveMetered()", async () => {
    const { db, state, accountId, productId, featureId, modelId } =
      createFakeDb({
        welcomeGrant: { creditsMilli: "100000", validityDays: 90 },
      });
    const service = new WalletService(db);

    const result = await service.reserveMetered(productId, "req-1", {
      accountId,
      featureId,
      modelId,
      meters: { input_tokens: "1000", output_tokens: "500" },
    });

    expect(result.hold).toBeDefined();
    expect(state.planGrants).toHaveLength(1);
    expect(state.buckets).toHaveLength(1);
    expect(state.buckets[0]!.grantedMilli).toBe(100_000n);
    expect(state.wallet!.balanceMilli).toBe(100_000n);
    expect(state.wallet!.heldMilli).toBeGreaterThan(0n);
  });
});
