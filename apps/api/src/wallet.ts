import {
  pricingDimensionsSchema,
  type PricingDimensions,
} from "@billing/contracts";
import { z } from "zod";
import { isDeepStrictEqual } from "node:util";
import { priceUsage, sumUsageItems, type MeteredUsage } from "./metering.js";
import {
  reserveLimits,
  limitStatus,
  extendLimits,
  closeLimits,
  consumeRequestLimits,
} from "./limits.js";
import { accrueGrants } from "./accrual.js";
import { effectiveEntitlements } from "./entitlements.js";
import {
  allocateCredits,
  applyCreditGrant,
  satisfiesEntitlements,
} from "@billing/core";
import {
  BadRequestException,
  ConflictException,
  HttpException,
  Logger,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { Database } from "./database.js";
import type { Prisma } from "./generated/prisma/client.js";

function parseWelcomeGrant(
  settings: unknown,
): { creditsMilli: bigint; validityDays: number | null } | null {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    return null;
  }
  const raw = (settings as Record<string, unknown>).welcomeGrant;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const config = raw as Record<string, unknown>;
  const rawCredits = config.creditsMilli;
  let creditsMilli: bigint;
  if (typeof rawCredits === "string" && /^[1-9][0-9]*$/.test(rawCredits)) {
    creditsMilli = BigInt(rawCredits);
  } else if (
    typeof rawCredits === "number" &&
    Number.isSafeInteger(rawCredits) &&
    rawCredits > 0
  ) {
    creditsMilli = BigInt(rawCredits);
  } else {
    return null;
  }
  const rawValidityDays = config.validityDays;
  let validityDays: number | null = null;
  if (rawValidityDays !== undefined && rawValidityDays !== null) {
    if (
      typeof rawValidityDays !== "number" ||
      !Number.isSafeInteger(rawValidityDays) ||
      rawValidityDays <= 0
    ) {
      return null;
    }
    validityDays = rawValidityDays;
  }
  return { creditsMilli, validityDays };
}

type Transaction = Prisma.TransactionClient;
const fail = (code: string): never => {
  throw new HttpException(
    { code },
    code === "INSUFFICIENT_CREDITS" ? 402 : 409,
  );
};

function samePricingDimensions(stored: unknown, input?: PricingDimensions) {
  const previous = pricingDimensionsSchema.parse(stored ?? {});
  const entries = Object.entries(input ?? {});
  return (
    entries.length === Object.keys(previous).length &&
    entries.every(([key, value]) => previous[key] === value)
  );
}

@Injectable()
export class WalletService {
  constructor(@Inject(Database) private readonly db: Database) {}

  private async lock(tx: Transaction, accountId: string, productId: string) {
    const account = await tx.billingAccount.findUnique({
      where: { id: accountId },
    });
    if (!account) throw new NotFoundException({ code: "ACCOUNT_NOT_FOUND" });
    await tx.$queryRaw`SELECT "id" FROM "BillingAccount" WHERE "id" = ${accountId}::uuid FOR UPDATE`;
    await tx.creditWallet.upsert({
      where: { accountId_productId: { accountId, productId } },
      create: { accountId, productId },
      update: {},
    });
    await this.ensureDefaultPlanGrant(tx, accountId, productId);
    await tx.$queryRaw`SELECT "accountId" FROM "CreditWallet" WHERE "accountId" = ${accountId}::uuid AND "productId" = ${productId}::uuid FOR UPDATE`;
    await this.ensureWelcomeGrant(tx, accountId, productId);
    return tx.creditWallet.findUniqueOrThrow({
      where: { accountId_productId: { accountId, productId } },
    });
  }

  private async ensureWelcomeGrant(
    tx: Transaction,
    accountId: string,
    productId: string,
  ) {
    const [product, account] = await Promise.all([
      tx.product.findUnique({
        where: { id: productId },
        select: { status: true, settings: true },
      }),
      tx.billingAccount.findUnique({
        where: { id: accountId },
        select: { status: true },
      }),
    ]);
    if (
      !product ||
      product.status !== "active" ||
      !account ||
      account.status !== "active"
    ) {
      return;
    }
    const welcome = parseWelcomeGrant(product.settings);
    if (!welcome) return;
    const operationKey = `welcome:${accountId}`;
    const existing = await tx.creditOperation.findUnique({
      where: { productId_operationKey: { productId, operationKey } },
      select: { id: true },
    });
    if (existing) return;
    const now = new Date();
    const rate = await tx.creditRateVersion.findFirst({
      where: {
        productId,
        publishedAt: { not: null },
        effectiveFrom: { lte: now },
      },
      orderBy: [{ effectiveFrom: "desc" }, { version: "desc" }],
    });
    if (!rate) return;
    const wallet = await tx.creditWallet.findUniqueOrThrow({
      where: { accountId_productId: { accountId, productId } },
    });
    const { repayment, available } = applyCreditGrant(
      welcome.creditsMilli,
      wallet.debtMilli,
    );
    if (available > 9223372036854775807n - wallet.balanceMilli) return;
    const expiresAt =
      welcome.validityDays !== null
        ? new Date(now.getTime() + welcome.validityDays * 86_400_000)
        : null;
    const operation = await tx.creditOperation.create({
      data: {
        accountId,
        productId,
        kind: "grant",
        operationKey,
        walletSeq: wallet.lastOperationSeq + 1n,
        balanceAfterMilli: wallet.balanceMilli + available,
        debtAfterMilli: wallet.debtMilli - repayment,
        meta: {
          kind: "welcome",
          creditsMilli: welcome.creditsMilli.toString(),
          validityDays: welcome.validityDays,
        },
      },
    });
    const bucket = await tx.creditBucket.create({
      data: {
        accountId,
        productId,
        kind: "trial",
        grantedMilli: welcome.creditsMilli,
        remainingMilli: available,
        expiresAt,
        creditRateVersionId: rate.id,
        sourceType: "promotion",
        sourceId: operation.id,
        operationId: operation.id,
      },
    });
    await tx.creditLedgerEntry.create({
      data: {
        accountId,
        productId,
        operationId: operation.id,
        bucketId: bucket.id,
        amountMilli: welcome.creditsMilli,
        reason: "promo",
      },
    });
    if (repayment > 0n) {
      await tx.creditLedgerEntry.createMany({
        data: [
          {
            accountId,
            productId,
            operationId: operation.id,
            bucketId: bucket.id,
            amountMilli: -repayment,
            reason: "debt_repayment",
          },
          {
            accountId,
            productId,
            operationId: operation.id,
            amountMilli: -repayment,
            reason: "debt",
          },
        ],
      });
    }
    const nextExpiryAt =
      expiresAt && (!wallet.nextExpiryAt || expiresAt < wallet.nextExpiryAt)
        ? expiresAt
        : wallet.nextExpiryAt;
    await tx.creditWallet.update({
      where: { accountId_productId: { accountId, productId } },
      data: {
        balanceMilli: { increment: available },
        debtMilli: { decrement: repayment },
        lastOperationSeq: { increment: 1 },
        version: { increment: 1 },
        nextExpiryAt,
      },
    });
  }

  public async ensureDefaultPlanGrantForAccount(
    accountId: string,
    productId: string,
  ): Promise<void> {
    await this.db.$transaction((tx) =>
      this.ensureDefaultPlanGrant(tx, accountId, productId),
    );
  }

  public async ensureDefaultPlanGrant(
    tx: Transaction,
    accountId: string,
    productId: string,
  ) {
    const product = await tx.product.findUnique({
      where: { id: productId },
      select: { code: true, status: true, settings: true },
    });
    if (!product || product.status !== "active") return;
    const settings =
      product.settings &&
      typeof product.settings === "object" &&
      !Array.isArray(product.settings)
        ? (product.settings as Record<string, unknown>)
        : null;
    const defaultPlanId =
      typeof settings?.defaultPlanId === "string"
        ? settings.defaultPlanId
        : null;
    if (!defaultPlanId || !z.uuid().safeParse(defaultPlanId).success) return;
    const idempotencyKey = `default:${accountId}`;
    const existing = await tx.planGrant.findUnique({
      where: {
        productId_idempotencyKey: { productId, idempotencyKey },
      },
      select: { id: true },
    });
    if (existing) return;
    await tx.$queryRaw`SELECT "id" FROM "BillingAccount" WHERE "id" = ${accountId}::uuid FOR UPDATE`;
    const account = await tx.billingAccount.findUnique({
      where: { id: accountId },
      select: { status: true },
    });
    if (!account || account.status === "deleted") return;
    const lockedExisting = await tx.planGrant.findUnique({
      where: {
        productId_idempotencyKey: { productId, idempotencyKey },
      },
      select: { id: true },
    });
    if (lockedExisting) return;
    await tx.$queryRaw`SELECT "id" FROM "Plan" WHERE "id" = ${defaultPlanId}::uuid FOR SHARE`;
    const plan = await tx.plan.findUnique({
      where: { id: defaultPlanId },
      select: { id: true, productScope: true, visibility: true },
    });
    if (
      !plan ||
      plan.visibility === "archived" ||
      !plan.productScope.includes(product.code)
    )
      return;
    await tx.planGrant.create({
      data: {
        accountId,
        productId,
        planId: plan.id,
        planVersionId: null,
        source: "default",
        idempotencyKey,
        startsAt: new Date(),
        status: "active",
      },
    });
  }

  private async expireBuckets(
    tx: Transaction,
    accountId: string,
    productId: string,
  ) {
    const now = new Date();
    let wallet = await tx.creditWallet.findUniqueOrThrow({
      where: { accountId_productId: { accountId, productId } },
    });
    const buckets = await tx.creditBucket.findMany({
      where: { accountId, productId, expiredAt: null, expiresAt: { lte: now } },
      orderBy: [{ expiresAt: "asc" }, { id: "asc" }],
    });
    for (const bucket of buckets) {
      if (bucket.remainingMilli > 0n) {
        const operation = await tx.creditOperation.create({
          data: {
            accountId,
            productId,
            kind: "expiry",
            operationKey: `expiry:${bucket.id}`,
            walletSeq: wallet.lastOperationSeq + 1n,
            balanceAfterMilli: wallet.balanceMilli - bucket.remainingMilli,
            debtAfterMilli: wallet.debtMilli,
          },
        });
        await tx.creditLedgerEntry.create({
          data: {
            accountId,
            productId,
            operationId: operation.id,
            bucketId: bucket.id,
            amountMilli: -bucket.remainingMilli,
            reason: "expiry",
          },
        });
        wallet = await tx.creditWallet.update({
          where: { accountId_productId: { accountId, productId } },
          data: {
            balanceMilli: { decrement: bucket.remainingMilli },
            lastOperationSeq: { increment: 1 },
            version: { increment: 1 },
          },
        });
      }
      await tx.creditBucket.update({
        where: { id: bucket.id },
        data: { remainingMilli: 0n, expiredAt: now },
      });
    }
    const next = await tx.creditBucket.findFirst({
      where: {
        accountId,
        productId,
        expiredAt: null,
        remainingMilli: { gt: 0n },
        expiresAt: { not: null },
      },
      orderBy: { expiresAt: "asc" },
    });
    const nextExpiryAt = next?.expiresAt ?? null;
    if (
      buckets.length > 0 ||
      (nextExpiryAt?.getTime() ?? null) !==
        (wallet.nextExpiryAt?.getTime() ?? null)
    ) {
      return tx.creditWallet.update({
        where: { accountId_productId: { accountId, productId } },
        data: { nextExpiryAt },
      });
    }
    return wallet;
  }

  private sameGrant(
    meta: unknown,
    input: {
      accountId: string;
      amountMilli: string;
      creditRateVersionId: string;
      kind?: "compensation" | "promo";
      reason?: string | null;
      expiresAt?: string | null;
    },
  ) {
    if (!meta || typeof meta !== "object") return false;
    const value = meta as Record<string, unknown>;
    return (
      value.accountId === input.accountId &&
      value.amountMilli === input.amountMilli &&
      value.creditRateVersionId === input.creditRateVersionId &&
      (value.kind ?? "compensation") === (input.kind ?? "compensation") &&
      (value.reason ?? null) === (input.reason ?? null) &&
      (value.expiresAt ?? null) === (input.expiresAt ?? null)
    );
  }

  async entitlements(accountId: string, productId: string) {
    return this.db.$transaction(async (tx) => {
      await this.ensureDefaultPlanGrant(tx, accountId, productId);
      return (await effectiveEntitlements(tx, accountId, productId)).values;
    });
  }

  async limits(
    accountId: string,
    productId: string,
    actorId?: string,
    featureId?: string,
  ) {
    return this.db.$transaction(async (tx) => {
      const wallet = await this.lock(tx, accountId, productId);
      const rights = await effectiveEntitlements(tx, accountId, productId);
      const feature = featureId
        ? await tx.productFeature.findFirst({
            where: { id: featureId, productId },
          })
        : null;
      if (featureId && !feature) fail("FEATURE_UNAVAILABLE");
      const buckets = await this.fundingBuckets(
        tx,
        accountId,
        productId,
        "pack",
      );
      const available = buckets.reduce(
        (sum, bucket) => sum + bucket.remainingMilli,
        0n,
      );
      const walletAvailable = wallet.balanceMilli - wallet.heldMilli;
      return {
        limits: await limitStatus(tx, {
          accountId,
          productId,
          actorId,
          featureId,
          featureKey: feature?.key,
          rules: rights.limits,
        }),
        purchasedAvailableMilli:
          wallet.debtMilli > 0n || walletAvailable <= 0n
            ? 0n
            : available < walletAvailable
              ? available
              : walletAvailable,
      };
    });
  }

  private async fundingBuckets(
    tx: Transaction,
    accountId: string,
    productId: string,
    fundingSource: "plan" | "pack" | null = null,
    excludingHold?: string,
  ) {
    const now = new Date();
    const buckets = await tx.creditBucket.findMany({
      where: {
        accountId,
        productId,
        expiredAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
    });
    const holds = await tx.creditHold.groupBy({
      by: ["fundingSource"],
      where: {
        accountId,
        productId,
        status: "open",
        id: { not: excludingHold },
      },
      _sum: { amountMilli: true },
    });
    const bucketSource = (kind: string) =>
      kind === "pack"
        ? "pack"
        : kind === "plan" || kind === "trial"
          ? "plan"
          : null;
    const unavailable = (source: "plan" | "pack") => {
      const own =
        holds.find((hold) => hold.fundingSource === source)?._sum.amountMilli ??
        0n;
      const flexible = fundingSource
        ? (holds.find((hold) => !hold.fundingSource)?._sum.amountMilli ?? 0n)
        : 0n;
      return own + flexible;
    };
    const protectedAmounts = new Map<string, bigint>();
    for (const source of ["plan", "pack"] as const) {
      if (fundingSource && fundingSource !== source) continue;
      const group = buckets.filter(
        (bucket) => bucketSource(bucket.kind) === source,
      );
      const total = group.reduce(
        (sum, bucket) => sum + bucket.remainingMilli,
        0n,
      );
      const held = unavailable(source);
      const protect = held < total ? held : total;
      if (protect > 0n) {
        for (const allocation of allocateCredits(group, protect, now))
          protectedAmounts.set(allocation.bucketId, allocation.amountMilli);
      }
    }
    return buckets
      .filter(
        (bucket) =>
          !fundingSource || bucketSource(bucket.kind) === fundingSource,
      )
      .map((bucket) => ({
        ...bucket,
        remainingMilli:
          bucket.remainingMilli - (protectedAmounts.get(bucket.id) ?? 0n),
      }));
  }

  async maintainWallets() {
    const now = new Date();
    const wallets = await this.db.creditWallet.findMany({
      where: {
        OR: [{ nextAccrualAt: { lte: now } }, { nextExpiryAt: { lte: now } }],
      },
      orderBy: [{ accountId: "asc" }, { productId: "asc" }],
      take: 100,
    });
    for (const wallet of wallets) {
      try {
        await this.balance(wallet.accountId, wallet.productId);
      } catch (error) {
        Logger.error(error, undefined, "WalletMaintenance");
      }
    }
  }

  async cleanupExpiredKeysAndWindows() {
    const now = Date.now();
    const usageKeyCutoff = new Date(now - 30 * 86_400_000);
    const limitWindowCutoff = new Date(now - 7 * 86_400_000);
    await this.db.usageEventKey.deleteMany({
      where: { createdAt: { lt: usageKeyCutoff } },
    });
    await this.db.limitUsageWindow.deleteMany({
      where: { windowEnd: { lt: limitWindowCutoff }, reserved: 0n },
    });
  }

  async expireHolds() {
    const holds = await this.db.creditHold.findMany({
      where: { status: "open", expiresAt: { lte: new Date() } },
      take: 100,
    });
    for (const hold of holds) {
      try {
        await this.close(hold.productId, hold.id, "expire");
      } catch (error) {
        Logger.error(error, undefined, "HoldExpiry");
      }
    }
  }

  async usage(accountId: string, productId: string, before?: string) {
    return this.db.usageEvent.findMany({
      where: {
        accountId,
        productId,
        ...(before ? { id: { lt: before } } : {}),
      },
      orderBy: { id: "desc" },
      take: 50,
    });
  }

  async history(accountId: string, productId: string, before?: string) {
    const ops = await this.db.creditOperation.findMany({
      where: {
        accountId,
        productId,
        ...(before ? { walletSeq: { lt: BigInt(before) } } : {}),
      },
      include: {
        ledgerEntries: { select: { amountMilli: true, reason: true } },
      },
      orderBy: { walletSeq: "desc" },
      take: 50,
    });
    const operationIds = ops
      .filter(({ kind }) => kind === "commit")
      .map(({ id }) => id);
    const partialOperations = new Set(
      operationIds.length
        ? (
            await this.db.usageEvent.findMany({
              where: {
                accountId,
                productId,
                status: "partial",
                operationId: { in: operationIds },
              },
              select: { operationId: true },
            })
          ).map(({ operationId }) => operationId)
        : [],
    );
    return ops.map(({ ledgerEntries, ...op }) => ({
      ...op,
      ...(partialOperations.has(op.id) ? { partialUsage: true } : {}),
      deltaMilli: ledgerEntries
        .filter((e) => e.reason !== "debt")
        .reduce((sum, e) => sum + e.amountMilli, 0n),
    }));
  }

  async dailyUsage(accountId: string, productId: string, days = 30) {
    const safeDays = Math.min(Math.max(Math.trunc(days), 1), 90);
    const now = new Date();
    const startUtc = new Date(
      Date.UTC(
        now.getUTCFullYear(),
        now.getUTCMonth(),
        now.getUTCDate() - (safeDays - 1),
      ),
    );
    const entries = await this.db.creditLedgerEntry.findMany({
      where: {
        accountId,
        productId,
        createdAt: { gte: startUtc },
        OR: [
          { reason: "consumption" },
          {
            reason: "debt",
            amountMilli: { gt: 0n },
            usageEventId: { not: null },
          },
        ],
      },
      select: {
        operationId: true,
        amountMilli: true,
        reason: true,
        createdAt: true,
      },
    });
    const byDate = new Map<string, { spentMilli: bigint; ops: Set<string> }>();
    for (let i = 0; i < safeDays; i++) {
      const d = new Date(startUtc.getTime() + i * 86_400_000);
      byDate.set(d.toISOString().slice(0, 10), {
        spentMilli: 0n,
        ops: new Set(),
      });
    }
    let totalSpentMilli = 0n;
    for (const entry of entries) {
      const key = entry.createdAt.toISOString().slice(0, 10);
      const bucket = byDate.get(key);
      if (!bucket) continue;
      const spent =
        entry.reason === "debt" ? entry.amountMilli : -entry.amountMilli;
      bucket.spentMilli += spent;
      bucket.ops.add(entry.operationId);
      totalSpentMilli += spent;
    }
    return {
      days: safeDays,
      totalSpentMilli,
      points: Array.from(byDate.entries()).map(([date, data]) => ({
        date,
        spentMilli: data.spentMilli,
        operationsCount: data.ops.size,
      })),
    };
  }
  async authorizeByok(
    productId: string,
    input: {
      accountId: string;
      featureId: string;
      modelId?: string;
      actorId?: string;
    },
  ) {
    return this.db.$transaction(async (tx) => {
      const account = await tx.billingAccount.findUnique({
        where: { id: input.accountId },
      });
      if (!account) {
        throw new NotFoundException({ code: "ACCOUNT_NOT_FOUND" });
      }
      if (account.status !== "active") fail("ACCOUNT_INACTIVE");
      const feature = await tx.productFeature.findFirst({
        where: {
          id: input.featureId,
          productId,
          pricing: "metered",
          status: "active",
        },
      });
      if (!feature) fail("FEATURE_UNAVAILABLE");
      const resolvedModelId = input.modelId ?? feature!.defaultModelId;
      if (!resolvedModelId) fail("MODEL_UNAVAILABLE");
      const access = await tx.productAiModel.findUnique({
        where: {
          productId_modelId: { productId, modelId: resolvedModelId! },
        },
        include: { aiModel: true },
      });
      if (!access?.isActive || access.aiModel.status === "disabled")
        fail("MODEL_UNAVAILABLE");
      await this.ensureDefaultPlanGrant(tx, input.accountId, productId);
      const rights = await effectiveEntitlements(
        tx,
        input.accountId,
        productId,
      );
      if (rights.values["byok.allowed"] !== true)
        throw new HttpException({ code: "BYOK_NOT_ALLOWED" }, 403);
      if (
        !satisfiesEntitlements(
          rights.definitions,
          rights.values,
          feature!.requires as Record<string, unknown>,
        )
      )
        throw new HttpException({ code: "ENTITLEMENT_DENIED" }, 403);
      if (
        !satisfiesEntitlements(
          rights.definitions,
          rights.values,
          access!.requires as Record<string, unknown>,
        )
      )
        throw new HttpException({ code: "ENTITLEMENT_DENIED" }, 403);
      await tx.$queryRaw`SELECT "id" FROM "BillingAccount" WHERE "id" = ${input.accountId}::uuid FOR UPDATE`;
      await consumeRequestLimits(
        tx,
        productId,
        input.accountId,
        feature!.id,
        rights.limits,
        input.actorId,
        feature!.key,
      );
      return {
        allowed: true as const,
        model: {
          id: access!.aiModel.id,
          provider: access!.aiModel.provider,
          model: access!.aiModel.model,
          variant: access!.aiModel.variant,
          kind: access!.aiModel.kind,
        },
      };
    });
  }
  async recordByokUsage(
    productId: string,
    idempotencyKey: string,
    input: {
      accountId: string;
      featureId: string;
      modelId?: string;
      actorId?: string;
      meters: Record<string, string>;
      dimensions?: PricingDimensions;
      items?: MeteredUsage["items"];
      rawUsage?: Record<string, unknown>;
      status: "ok" | "partial" | "error";
    },
  ) {
    const key = `byok:${idempotencyKey}`;
    return this.db.$transaction(async (tx) => {
      const existingKey = await tx.usageEventKey.findUnique({
        where: { productId_idempotencyKey: { productId, idempotencyKey: key } },
      });
      if (existingKey) {
        return {
          id: existingKey.usageEventId,
          byok: true as const,
          costNanos: "0" as const,
          creditsChargedMilli: "0" as const,
        };
      }
      const [account, feature, model] = await Promise.all([
        tx.billingAccount.findUnique({ where: { id: input.accountId } }),
        tx.productFeature.findFirst({
          where: { id: input.featureId, productId, status: "active" },
        }),
        input.modelId
          ? tx.aiModel.findUnique({ where: { id: input.modelId } })
          : Promise.resolve(null),
      ]);
      if (!account) {
        throw new NotFoundException({ code: "ACCOUNT_NOT_FOUND" });
      }
      if (!feature) {
        throw new BadRequestException({ code: "FEATURE_NOT_FOUND" });
      }
      const meters = input.items ? sumUsageItems(input.items) : input.meters;
      const usage = await tx.usageEvent.create({
        data: {
          accountId: input.accountId,
          productId,
          actorId: input.actorId,
          featureId: feature.id,
          modelId: model?.id,
          provider: model?.provider,
          model: model?.model,
          meters,
          usageItems: input.items,
          pricingDimensions: input.dimensions,
          inputTokens: BigInt(meters.input_tokens ?? "0"),
          outputTokens:
            BigInt(meters.output_tokens ?? "0") +
            BigInt(meters.reasoning_tokens ?? "0"),
          costNanos: 0n,
          costSource: "byok",
          creditsChargedMilli: 0n,
          status: input.status,
          byok: true,
          idempotencyKey: key,
          rawUsage: input.rawUsage as Prisma.InputJsonObject | undefined,
          occurredAt: new Date(),
        },
      });
      await tx.usageEventKey.create({
        data: {
          productId,
          idempotencyKey: key,
          usageEventId: usage.id,
        },
      });
      return {
        id: usage.id,
        byok: true as const,
        costNanos: "0" as const,
        creditsChargedMilli: "0" as const,
      };
    });
  }

  async balance(accountId: string, productId: string) {
    return this.db.$transaction(async (tx) => {
      await this.lock(tx, accountId, productId);
      const current = await this.expireBuckets(tx, accountId, productId);
      const { accrued } = await accrueGrants(tx, accountId, productId);
      if (accrued) {
        return this.expireBuckets(tx, accountId, productId);
      }
      return current;
    });
  }

  async grant(
    productId: string,
    key: string,
    input: {
      accountId: string;
      amountMilli: string;
      creditRateVersionId: string;
      kind?: "compensation" | "promo";
      reason?: string | null;
      expiresAt?: string | null;
    },
    actorIdentityId?: string,
  ) {
    return this.db.$transaction(async (tx) => {
      await this.lock(tx, input.accountId, productId);
      const account = await tx.billingAccount.findUniqueOrThrow({
        where: { id: input.accountId },
      });
      if (account.status === "deleted") fail("ACCOUNT_INACTIVE");
      const expiredWallet = await this.expireBuckets(
        tx,
        input.accountId,
        productId,
      );
      const { accrued } = await accrueGrants(tx, input.accountId, productId);
      const wallet = accrued
        ? await this.expireBuckets(tx, input.accountId, productId)
        : expiredWallet;
      const prior = await tx.creditOperation.findUnique({
        where: { productId_operationKey: { productId, operationKey: key } },
      });
      if (prior) {
        if (
          prior.accountId !== input.accountId ||
          !this.sameGrant(prior.meta, input)
        )
          fail("IDEMPOTENCY_CONFLICT");
        return prior;
      }
      const rate = await tx.creditRateVersion.findFirst({
        where: {
          id: input.creditRateVersionId,
          productId,
          publishedAt: { not: null },
          effectiveFrom: { lte: new Date() },
        },
      });
      if (!rate) fail("INVALID_CREDIT_RATE");
      const amount = BigInt(input.amountMilli);
      const { repayment, available } = applyCreditGrant(
        amount,
        wallet.debtMilli,
      );
      if (available > 9223372036854775807n - wallet.balanceMilli)
        fail("AMOUNT_OUT_OF_RANGE");
      const bucketKind = input.kind ?? "compensation";
      const expiresAt = input.expiresAt ? new Date(input.expiresAt) : null;
      if (expiresAt && expiresAt.getTime() <= Date.now()) {
        fail("INVALID_REQUEST");
      }
      const operation = await tx.creditOperation.create({
        data: {
          accountId: input.accountId,
          productId,
          kind: "grant",
          operationKey: key,
          walletSeq: wallet.lastOperationSeq + 1n,
          balanceAfterMilli: wallet.balanceMilli + available,
          debtAfterMilli: wallet.debtMilli - repayment,
          meta: input,
        },
      });
      const bucket = await tx.creditBucket.create({
        data: {
          accountId: input.accountId,
          productId,
          kind: bucketKind,
          grantedMilli: amount,
          remainingMilli: available,
          expiresAt,
          creditRateVersionId: input.creditRateVersionId,
          sourceType: "manual",
          sourceId: operation.id,
          operationId: operation.id,
        },
      });
      await tx.creditLedgerEntry.create({
        data: {
          accountId: input.accountId,
          productId,
          operationId: operation.id,
          bucketId: bucket.id,
          amountMilli: amount,
          reason: bucketKind === "promo" ? "promo" : "adjustment",
        },
      });
      if (repayment > 0n) {
        await tx.creditLedgerEntry.createMany({
          data: [
            {
              accountId: input.accountId,
              productId,
              operationId: operation.id,
              bucketId: bucket.id,
              amountMilli: -repayment,
              reason: "debt_repayment",
            },
            {
              accountId: input.accountId,
              productId,
              operationId: operation.id,
              amountMilli: -repayment,
              reason: "debt",
            },
          ],
        });
      }
      const nextExpiryAt =
        expiresAt && (!wallet.nextExpiryAt || expiresAt < wallet.nextExpiryAt)
          ? expiresAt
          : wallet.nextExpiryAt;
      await tx.creditWallet.update({
        where: {
          accountId_productId: { accountId: input.accountId, productId },
        },
        data: {
          balanceMilli: { increment: available },
          debtMilli: { decrement: repayment },
          lastOperationSeq: { increment: 1 },
          version: { increment: 1 },
          nextExpiryAt,
        },
      });
      if (actorIdentityId)
        await tx.adminAuditLog.create({
          data: {
            actorIdentityId,
            action: "credits.grant",
            targetType: "CreditOperation",
            targetId: operation.id,
            after: {
              accountId: input.accountId,
              productId,
              amountMilli: input.amountMilli,
              kind: bucketKind,
              reason: input.reason ?? null,
              expiresAt: input.expiresAt ?? null,
            },
          },
        });
      return operation;
    });
  }

  async reserveMetered(
    productId: string,
    key: string,
    input: {
      accountId: string;
      featureId: string;
      modelId?: string;
      meters: Record<string, string>;
      dimensions?: PricingDimensions;
      items?: MeteredUsage["items"];
      actorId?: string;
      allowPurchasedCredits?: boolean;
    },
  ) {
    return this.db.$transaction(async (tx) => {
      const feature = await tx.productFeature.findFirst({
        where: {
          id: input.featureId,
          productId,
          pricing: "metered",
          status: "active",
        },
      });
      if (!feature) fail("FEATURE_UNAVAILABLE");
      const resolvedModelId = input.modelId ?? feature!.defaultModelId;
      if (!resolvedModelId) fail("MODEL_UNAVAILABLE");
      const access = await tx.productAiModel.findUnique({
        where: {
          productId_modelId: { productId, modelId: resolvedModelId! },
        },
        include: { aiModel: true },
      });
      if (!access?.isActive || access.aiModel.status === "disabled")
        fail("MODEL_UNAVAILABLE");
      await this.lock(tx, input.accountId, productId);
      const rights = await effectiveEntitlements(
        tx,
        input.accountId,
        productId,
      );
      if (
        !satisfiesEntitlements(
          rights.definitions,
          rights.values,
          access!.requires as Record<string, unknown>,
        )
      )
        throw new HttpException({ code: "ENTITLEMENT_DENIED" }, 403);
      const snapshot = await priceUsage(
        tx,
        productId,
        resolvedModelId!,
        input.meters,
        new Date(),
        undefined,
        undefined,
        { dimensions: input.dimensions, items: input.items },
      );
      const hold = await this.reserveInTx(
        tx,
        productId,
        key,
        {
          accountId: input.accountId,
          featureId: input.featureId,
          actorId: input.actorId,
          allowPurchasedCredits: input.allowPurchasedCredits,
          amountMilli: (snapshot.credits || 1n).toString(),
          estimatedCostNanos: snapshot.cost.toString(),
          pricingDimensions: input.dimensions,
          modelId: resolvedModelId!,
          modelPriceVersionId: snapshot.price.id,
          creditRateVersionId: snapshot.rate.id,
          markupPolicyVersionId: snapshot.markup.id,
        },
        rights,
        true,
      );
      return { hold, model: snapshot.model };
    });
  }

  async reserve(
    productId: string,
    key: string,
    input: {
      accountId: string;
      featureId: string;
      amountMilli: string;
      allowPurchasedCredits?: boolean;
      actorId?: string;
      estimatedCostNanos?: string;
      modelId?: string;
      modelPriceVersionId?: string;
      creditRateVersionId?: string;
      markupPolicyVersionId?: string;
    },
  ) {
    return this.db.$transaction((tx) =>
      this.reserveInTx(tx, productId, key, input),
    );
  }

  private async reserveInTx(
    tx: Transaction,
    productId: string,
    key: string,
    input: {
      accountId: string;
      featureId: string;
      amountMilli: string;
      allowPurchasedCredits?: boolean;
      actorId?: string;
      estimatedCostNanos?: string;
      pricingDimensions?: PricingDimensions;
      modelId?: string;
      modelPriceVersionId?: string;
      creditRateVersionId?: string;
      markupPolicyVersionId?: string;
    },
    precomputedRights?: Awaited<ReturnType<typeof effectiveEntitlements>>,
    alreadyLocked = false,
  ) {
    if (!alreadyLocked) {
      await this.lock(tx, input.accountId, productId);
    }
    const expiredWallet = await this.expireBuckets(
      tx,
      input.accountId,
      productId,
    );
    const { accrued } = await accrueGrants(tx, input.accountId, productId);
    const wallet = accrued
      ? await this.expireBuckets(tx, input.accountId, productId)
      : expiredWallet;
    const prior = await tx.creditHold.findUnique({
      where: { productId_idempotencyKey: { productId, idempotencyKey: key } },
    });
    if (prior) {
      if (
        prior.modelId !== (input.modelId ?? null) ||
        prior.accountId !== input.accountId ||
        prior.featureId !== input.featureId ||
        prior.actorId !== (input.actorId ?? null) ||
        prior.allowPurchasedCredits !==
          (input.allowPurchasedCredits ?? false) ||
        !samePricingDimensions(
          prior.pricingDimensions,
          input.pricingDimensions,
        ) ||
        prior.estimatedCostNanos !==
          (input.estimatedCostNanos === undefined
            ? null
            : BigInt(input.estimatedCostNanos)) ||
        prior.amountMilli !== BigInt(input.amountMilli)
      )
        fail("IDEMPOTENCY_CONFLICT");
      return prior;
    }
    const feature = await tx.productFeature.findFirst({
      where: { id: input.featureId, productId, status: "active" },
    });
    if (!feature) throw new ConflictException({ code: "FEATURE_UNAVAILABLE" });
    const entitlements =
      precomputedRights ??
      (await effectiveEntitlements(tx, input.accountId, productId));
    if (
      !satisfiesEntitlements(
        entitlements.definitions,
        entitlements.values,
        feature.requires as Record<string, unknown>,
      )
    )
      throw new HttpException({ code: "ENTITLEMENT_DENIED" }, 403);
    const account = await tx.billingAccount.findUniqueOrThrow({
      where: { id: input.accountId },
    });
    if (account.status !== "active") fail("ACCOUNT_INACTIVE");
    const amount = BigInt(input.amountMilli);
    const buckets = await tx.creditBucket.findMany({
      where: {
        accountId: input.accountId,
        productId,
        expiredAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
    });
    const spendable = buckets.reduce(
      (sum, bucket) => sum + bucket.remainingMilli,
      0n,
    );
    if (
      spendable - wallet.heldMilli < amount ||
      wallet.debtMilli > 0n ||
      wallet.balanceMilli - wallet.heldMilli < amount
    )
      fail("INSUFFICIENT_CREDITS");
    const governed = entitlements.limits.some(
      (rule) =>
        rule.appliesTo === "subscription" &&
        (!rule.feature ||
          rule.feature === feature.id ||
          rule.feature === feature.key),
    );
    const availableFrom = async (source: "plan" | "pack") =>
      (
        await this.fundingBuckets(tx, input.accountId, productId, source)
      ).reduce((sum, bucket) => sum + bucket.remainingMilli, 0n);
    const { reservations: limitReservations, fundingSource } =
      await reserveLimits(
        tx,
        {
          productId,
          accountId: input.accountId,
          featureId: feature.id,
          featureKey: feature.key,
          actorId: input.actorId,
          rules: entitlements.limits,
        },
        amount,
        input.estimatedCostNanos === undefined
          ? undefined
          : BigInt(input.estimatedCostNanos),
        {
          planAvailable: governed ? await availableFrom("plan") : 0n,
          packAvailable:
            governed && input.allowPurchasedCredits
              ? await availableFrom("pack")
              : 0n,
          allowPurchasedCredits: input.allowPurchasedCredits ?? false,
        },
      );
    const hold = await tx.creditHold.create({
      data: {
        ...input,
        amountMilli: amount,
        estimatedCostNanos:
          input.estimatedCostNanos === undefined
            ? null
            : BigInt(input.estimatedCostNanos),
        productId,
        idempotencyKey: key,
        limitReservations,
        fundingSource,
        expiresAt: new Date(Date.now() + feature.defaultHoldTtlSec * 1000),
      },
    });
    await tx.creditWallet.update({
      where: {
        accountId_productId: { accountId: input.accountId, productId },
      },
      data: { heldMilli: { increment: amount }, version: { increment: 1 } },
    });
    return hold;
  }

  async close(
    productId: string,
    holdId: string,
    action: "commit" | "release" | "expire",
    actual?: { creditsMilli: bigint; costNanos: bigint },
    metered?: MeteredUsage,
  ) {
    return this.db.$transaction(async (tx) => {
      const initial = await tx.creditHold.findFirst({
        where: { id: holdId, productId },
      });
      if (!initial) throw new NotFoundException({ code: "HOLD_NOT_FOUND" });
      const wallet = await this.lock(tx, initial.accountId, productId);
      const hold = await tx.creditHold.findUniqueOrThrow({
        where: { id: holdId },
      });
      if (action === "commit" && hold.modelId && !metered)
        fail("METERED_USAGE_REQUIRED");
      const dimensions =
        metered?.dimensions ??
        (hold.pricingDimensions === null
          ? undefined
          : pricingDimensionsSchema.parse(hold.pricingDimensions));
      const meters = metered?.items
        ? sumUsageItems(metered.items)
        : metered?.meters;
      const priced =
        metered && hold.modelId
          ? await priceUsage(
              tx,
              productId,
              hold.modelId,
              metered.meters,
              hold.createdAt,
              hold,
              metered.providerCostNanos,
              {
                dimensions,
                items: metered.items,
                isZeroError:
                  metered.status === "error" &&
                  Object.values(meters ?? {}).every((v) => BigInt(v) === 0n),
              },
            )
          : undefined;
      if (metered && !priced) fail("INVALID_METERED_HOLD");
      if (priced)
        actual = { creditsMilli: priced.credits, costNanos: priced.cost };
      const product = await tx.product.findUniqueOrThrow({
        where: { id: productId },
      });
      const outsideWindow =
        action === "commit" &&
        metered &&
        Date.now() >
          hold.expiresAt.getTime() + product.lateCommitWindowSec * 1000;
      const charged =
        outsideWindow ||
        (metered?.status === "error" && actual?.costNanos === 0n)
          ? 0n
          : (actual?.creditsMilli ?? hold.amountMilli);
      if (
        actual &&
        (action !== "commit" ||
          charged < 0n ||
          (!metered && charged > hold.amountMilli) ||
          actual.costNanos < 0n)
      )
        fail("INVALID_ACTUAL_USAGE");
      const status =
        action === "commit"
          ? "committed"
          : action === "expire"
            ? "expired"
            : "released";
      if (
        action === "expire" &&
        (hold.status !== "open" || hold.expiresAt > new Date())
      )
        return hold;
      if (action === "release" && hold.status === "expired") return hold;
      if (hold.status === status) {
        if (action === "commit" && actual) {
          const previous = await tx.usageEvent.findFirst({
            where: { holdId: hold.id, productId },
          });
          if (
            !previous ||
            previous.creditsChargedMilli !== charged ||
            previous.costNanos !== actual.costNanos ||
            (metered &&
              (!isDeepStrictEqual(previous.meters, meters) ||
                !isDeepStrictEqual(
                  previous.usageItems ?? null,
                  metered.items ?? null,
                ) ||
                !isDeepStrictEqual(
                  previous.pricingDimensions ?? null,
                  dimensions ?? null,
                )))
          )
            fail("IDEMPOTENCY_CONFLICT");
        }
        return hold;
      }
      const late =
        action === "commit" &&
        (hold.status === "expired" ||
          hold.status === "released" ||
          hold.expiresAt <= new Date());
      if (
        hold.status !== "open" &&
        !(
          (hold.status === "expired" || hold.status === "released") &&
          late &&
          metered
        )
      )
        fail("HOLD_CLOSED");
      if (late && !metered) fail("HOLD_EXPIRED");
      const reserved = hold.status === "open" ? hold.amountMilli : 0n;
      let paid = charged;
      let debt = 0n;
      if (action === "commit") {
        let currentWallet = wallet;
        if (metered) {
          const expiredWallet = await this.expireBuckets(
            tx,
            hold.accountId,
            productId,
          );
          const { accrued } = await accrueGrants(tx, hold.accountId, productId);
          currentWallet = accrued
            ? await this.expireBuckets(tx, hold.accountId, productId)
            : expiredWallet;
        }
        const buckets = await this.fundingBuckets(
          tx,
          hold.accountId,
          productId,
          hold.fundingSource,
          hold.id,
        );
        const availableBuckets = buckets
          .filter((b) => b.expiresAt === null || b.expiresAt > new Date())
          .reduce((sum, b) => sum + b.remainingMilli, 0n);
        const availableWallet =
          currentWallet.balanceMilli - currentWallet.heldMilli + reserved;
        const available =
          availableBuckets < availableWallet
            ? availableBuckets
            : availableWallet;
        if (!metered && available < charged) fail("CREDITS_EXPIRED");
        paid = charged < available ? charged : available > 0n ? available : 0n;
        debt = charged - paid;
        let allocations;
        try {
          allocations =
            paid === 0n ? [] : allocateCredits(buckets, paid, new Date());
        } catch (error) {
          if (
            error instanceof RangeError &&
            error.message === "Insufficient credits"
          )
            fail("CREDITS_EXPIRED");
          throw error;
        }
        const operation = await tx.creditOperation.create({
          data: {
            accountId: hold.accountId,
            productId,
            kind: "commit",
            operationKey: `commit:${hold.id}`,
            walletSeq: currentWallet.lastOperationSeq + 1n,
            balanceAfterMilli: currentWallet.balanceMilli - paid,
            debtAfterMilli: currentWallet.debtMilli + debt,
          },
        });
        const usage = await tx.usageEvent.create({
          data: {
            accountId: hold.accountId,
            productId,
            featureId: hold.featureId!,
            holdId,
            operationId: operation.id,
            isLate: late,
            actorId: hold.actorId,
            modelId: hold.modelId,
            modelPriceVersionId: hold.modelPriceVersionId,
            creditRateVersionId: hold.creditRateVersionId,
            markupPolicyVersionId: hold.markupPolicyVersionId,
            provider: priced?.model.provider,
            model: priced?.model.model,
            meters,
            usageItems: metered?.items,
            billableItems: priced?.billableItems,
            pricingDimensions: dimensions,
            inputTokens: BigInt(meters?.input_tokens ?? "0"),
            outputTokens:
              BigInt(meters?.output_tokens ?? "0") +
              BigInt(meters?.reasoning_tokens ?? "0"),
            rawUsage: metered?.rawUsage as Prisma.InputJsonObject | undefined,
            costSource:
              priced?.costSource ??
              (actual
                ? "provider"
                : hold.estimatedCostNanos === null
                  ? "unknown"
                  : "estimate"),
            costNanos: actual?.costNanos ?? hold.estimatedCostNanos ?? 0n,
            status: metered?.status ?? "ok",
            creditsChargedMilli: charged,
            idempotencyKey: `commit:${hold.id}`,
            occurredAt: new Date(),
          },
        });
        await tx.usageEventKey.create({
          data: {
            productId,
            idempotencyKey: usage.idempotencyKey,
            usageEventId: usage.id,
          },
        });
        if (debt > 0n)
          await tx.creditLedgerEntry.create({
            data: {
              accountId: hold.accountId,
              productId,
              operationId: operation.id,
              amountMilli: debt,
              reason: "debt",
              usageEventId: usage.id,
              holdId,
            },
          });
        if (late || charged > hold.amountMilli || debt > 0n)
          await tx.adminTask.upsert({
            where: { dedupeKey: `metering:${hold.id}` },
            update: {},
            create: {
              kind: "metering_discrepancy",
              dedupeKey: `metering:${hold.id}`,
              accountId: hold.accountId,
              details: {
                holdId: hold.id,
                isLate: late,
                reservedMilli: hold.amountMilli.toString(),
                chargedMilli: charged.toString(),
                debtMilli: debt.toString(),
              },
            },
          });
        for (const allocation of allocations) {
          await tx.creditBucket.update({
            where: { id: allocation.bucketId },
            data: { remainingMilli: { decrement: allocation.amountMilli } },
          });
          await tx.creditLedgerEntry.create({
            data: {
              accountId: hold.accountId,
              productId,
              operationId: operation.id,
              bucketId: allocation.bucketId,
              amountMilli: -allocation.amountMilli,
              reason: "consumption",
              usageEventId: usage.id,
              holdId,
            },
          });
        }
      }
      await tx.creditWallet.update({
        where: {
          accountId_productId: { accountId: hold.accountId, productId },
        },
        data: {
          heldMilli: { decrement: reserved },
          balanceMilli: {
            decrement: action === "commit" ? paid : 0n,
          },
          debtMilli: { increment: action === "commit" ? debt : 0n },
          lastOperationSeq: { increment: action === "commit" ? 1 : 0 },
          version: { increment: 1 },
        },
      });
      if (reserved > 0n || action === "commit")
        await closeLimits(
          tx,
          hold.limitReservations,
          action === "commit",
          {
            credits: charged,
            cost_nanos: actual?.costNanos ?? hold.estimatedCostNanos ?? 0n,
          },
          reserved > 0n,
        );
      return tx.creditHold.update({
        where: { id: holdId },
        data: {
          status,
          closedAt: new Date(),
          committedMilli: action === "commit" ? charged : 0n,
        },
      });
    });
  }

  async extendHold(
    productId: string,
    holdId: string,
    extendSec?: number,
    meters?: Record<string, string>,
  ) {
    return this.db.$transaction(async (tx) => {
      const initial = await tx.creditHold.findFirst({
        where: { id: holdId, productId },
      });
      if (!initial) throw new NotFoundException({ code: "HOLD_NOT_FOUND" });
      const initialWallet = await this.lock(tx, initial.accountId, productId);
      const expiredWallet = await this.expireBuckets(
        tx,
        initial.accountId,
        productId,
      );
      const { accrued } = await accrueGrants(tx, initial.accountId, productId);
      const wallet = accrued
        ? await this.expireBuckets(tx, initial.accountId, productId)
        : (expiredWallet ?? initialWallet);
      const hold = await tx.creditHold.findUniqueOrThrow({
        where: { id: holdId },
      });
      if (hold.status !== "open") fail("HOLD_CLOSED");
      const now = Date.now();
      if (hold.expiresAt.getTime() <= now) fail("HOLD_EXPIRED");
      let ttlSec = extendSec;
      if (ttlSec === undefined) {
        const feature = hold.featureId
          ? await tx.productFeature.findUnique({
              where: { id: hold.featureId },
              select: { defaultHoldTtlSec: true },
            })
          : null;
        ttlSec = feature?.defaultHoldTtlSec ?? 300;
      }
      if (meters && Object.keys(meters).length > 0 && hold.modelId) {
        const priced = await priceUsage(
          tx,
          productId,
          hold.modelId,
          meters,
          hold.createdAt,
          hold,
          undefined,
          {
            estimate: true,
            dimensions: pricingDimensionsSchema.parse(
              hold.pricingDimensions ?? {},
            ),
          },
        );
        const deltaMilli =
          priced.credits > hold.amountMilli
            ? priced.credits - hold.amountMilli
            : 0n;
        const deltaCostNanos =
          priced.cost > (hold.estimatedCostNanos ?? 0n)
            ? priced.cost - (hold.estimatedCostNanos ?? 0n)
            : 0n;
        if (deltaMilli > 0n || deltaCostNanos > 0n) {
          if (deltaMilli > 0n) {
            const buckets = await this.fundingBuckets(
              tx,
              hold.accountId,
              productId,
              hold.fundingSource,
              hold.id,
            );
            const spendable = buckets.reduce(
              (sum, bucket) => sum + bucket.remainingMilli,
              0n,
            );
            if (
              spendable < hold.amountMilli + deltaMilli ||
              wallet.debtMilli > 0n ||
              wallet.balanceMilli - wallet.heldMilli < deltaMilli
            ) {
              fail("INSUFFICIENT_CREDITS");
            }
          }
          let updatedReservations = hold.limitReservations;
          if (
            hold.featureId &&
            Array.isArray(hold.limitReservations) &&
            hold.limitReservations.length > 0
          ) {
            const [rights, feature] = await Promise.all([
              effectiveEntitlements(tx, hold.accountId, productId),
              tx.productFeature.findUnique({
                where: { id: hold.featureId },
                select: { key: true },
              }),
            ]);
            updatedReservations = await extendLimits(
              tx,
              productId,
              hold.limitReservations,
              deltaMilli,
              deltaCostNanos,
              hold.accountId,
              hold.featureId,
              rights.limits,
              hold.actorId ?? undefined,
              feature?.key ?? undefined,
            );
          }
          if (deltaMilli > 0n) {
            await tx.creditWallet.update({
              where: {
                accountId_productId: { accountId: hold.accountId, productId },
              },
              data: {
                heldMilli: { increment: deltaMilli },
                version: { increment: 1 },
              },
            });
          }
          return tx.creditHold.update({
            where: { id: holdId },
            data: {
              ...(deltaMilli > 0n ? { amountMilli: priced.credits } : {}),
              ...(deltaCostNanos > 0n
                ? { estimatedCostNanos: priced.cost }
                : {}),
              limitReservations: updatedReservations ?? [],
              expiresAt: new Date(now + ttlSec * 1000),
            },
          });
        }
      }
      return tx.creditHold.update({
        where: { id: holdId },
        data: {
          expiresAt: new Date(now + ttlSec * 1000),
        },
      });
    });
  }
}
