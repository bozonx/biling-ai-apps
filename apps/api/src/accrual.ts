import { ConflictException } from "@nestjs/common";
import type { Prisma } from "./generated/prisma/client.js";

import { accrualBoundary as boundary, applyCreditGrant } from "@billing/core";

export type DebtPolicy = "carry_over" | "forgive_on_renewal";

export function parseDebtPolicy(settings: unknown): DebtPolicy {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    return "carry_over";
  }
  const value = (settings as Record<string, unknown>).debtPolicy;
  return value === "forgive_on_renewal" ? "forgive_on_renewal" : "carry_over";
}

export async function accrueGrants(
  tx: Prisma.TransactionClient,
  accountId: string,
  productId: string,
): Promise<{ accrued: boolean }> {
  const now = new Date();
  const product = await tx.product.findUniqueOrThrow({
    where: { id: productId },
  });
  const account = await tx.billingAccount.findUniqueOrThrow({
    where: { id: accountId },
  });
  if (product.status !== "active" || account.status !== "active") {
    return { accrued: false };
  }
  const grants = await tx.planGrant.findMany({
    where: {
      accountId,
      productId,
      status: "active",
      startsAt: { lte: now },
      OR: [{ endsAt: null }, { endsAt: { gt: now } }],
    },
    include: { planVersion: { include: { plan: true } } },
  });
  const subscriptions = await tx.subscription.findMany({
    where: {
      accountId,
      status: { in: ["active", "trialing"] },
      endedAt: null,
      currentPeriodStart: { lte: now },
      currentPeriodEnd: { gt: now },
    },
    include: {
      planVersion: { include: { plan: true } },
      payments: {
        where: { status: { in: ["succeeded", "partially_refunded"] } },
      },
    },
  });
  const sources = [
    ...grants.map((grant) => ({
      ...grant,
      sourceType: "plan_grant" as const,
      keyPrefix: "grant",
      bucketKind: "plan" as const,
      isTrial: false,
      subscriptionAnchor: null,
      quantity: 1,
    })),
    ...subscriptions
      .filter((subscription) => {
        if (subscription.status === "trialing") {
          const trialEnd =
            subscription.trialEndsAt ?? subscription.currentPeriodEnd;
          return trialEnd > now;
        }
        return subscription.payments.some(
          (payment) =>
            payment.accountId === accountId &&
            payment.planVersionId === subscription.planVersionId &&
            payment.refundedMicros < payment.grossMicros &&
            payment.periodStart &&
            payment.periodStart <= subscription.currentPeriodStart &&
            payment.periodEnd &&
            payment.periodEnd >= subscription.currentPeriodEnd,
        );
      })
      .map((subscription) => ({
        id: subscription.id,
        planVersion: subscription.planVersion,
        planId: null,
        startsAt: subscription.currentPeriodStart,
        subscriptionAnchor: subscription.creditGrantAnchor,
        endsAt:
          subscription.status === "trialing"
            ? (subscription.trialEndsAt ?? subscription.currentPeriodEnd)
            : subscription.currentPeriodEnd,
        sourceType: "subscription" as const,
        keyPrefix: subscription.status === "trialing" ? "sub:trial" : "sub",
        bucketKind:
          subscription.status === "trialing"
            ? ("trial" as const)
            : ("plan" as const),
        isTrial: subscription.status === "trialing",
        quantity: subscription.quantity,
      })),
  ];
  const debtPolicy = parseDebtPolicy(product.settings);
  let nextAccrualAt: Date | null = null;
  let accrued = false;
  for (const grant of sources) {
    const version =
      grant.planVersion ??
      (grant.planId
        ? await tx.planVersion.findFirst({
            where: {
              planId: grant.planId,
              publishedAt: { not: null },
              revokedAt: null,
              effectiveFrom: { lte: now },
              OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
            },
            orderBy: [{ effectiveFrom: "desc" }, { version: "desc" }],
            include: { plan: true },
          })
        : null);
    if (
      !version ||
      !version.publishedAt ||
      version.revokedAt ||
      version.effectiveFrom > now ||
      !version.plan.productScope.includes(product.code)
    )
      continue;
    const count = version.creditGrantIntervalCount;
    if (count < 1)
      throw new ConflictException({ code: "INVALID_ACCRUAL_CONFIGURATION" });
    const continuous =
      version.continuousCreditGrants &&
      grant.sourceType === "subscription" &&
      !grant.isTrial;
    const anchor = continuous
      ? (grant.subscriptionAnchor ?? grant.startsAt)
      : grant.startsAt;
    if (continuous && !grant.subscriptionAnchor) {
      await tx.subscription.updateMany({
        where: { id: grant.id, creditGrantAnchor: null },
        data: { creditGrantAnchor: anchor },
      });
    }
    let index = 0;
    // Binary search avoids iterating over missed periods for dormant accounts.
    let high = 1;
    while (boundary(anchor, version.creditGrantInterval, count, high) <= now)
      high *= 2;
    while (index + 1 < high) {
      const mid = Math.floor((index + high) / 2);
      if (boundary(anchor, version.creditGrantInterval, count, mid) <= now)
        index = mid;
      else high = mid;
    }
    const start = boundary(anchor, version.creditGrantInterval, count, index);
    const fullEnd = boundary(
      anchor,
      version.creditGrantInterval,
      count,
      index + 1,
    );
    const end =
      !continuous && grant.endsAt && grant.endsAt < fullEnd
        ? grant.endsAt
        : fullEnd;
    const next = grant.endsAt && grant.endsAt < end ? grant.endsAt : end;
    if (!nextAccrualAt || next < nextAccrualAt) nextAccrualAt = next;
    const rawGrants = grant.isTrial
      ? version.trialCreditGrants
      : version.creditGrants;
    if (!rawGrants || typeof rawGrants !== "object" || Array.isArray(rawGrants))
      throw new ConflictException({ code: "INVALID_ACCRUAL_CONFIGURATION" });
    const values = rawGrants as Record<string, unknown>;
    const value = values[product.code];
    if (value === undefined || value === 0 || value === "0") continue;
    if (
      !(typeof value === "string" && /^[1-9][0-9]*$/.test(value)) &&
      !(typeof value === "number" && Number.isSafeInteger(value) && value > 0)
    )
      throw new ConflictException({ code: "INVALID_ACCRUAL_CONFIGURATION" });
    const amount = grant.isTrial
      ? BigInt(value as string | number) * BigInt(grant.quantity)
      : (BigInt(value as string | number) *
          BigInt(grant.quantity) *
          BigInt(end.getTime() - start.getTime())) /
        BigInt(fullEnd.getTime() - start.getTime());
    if (amount === 0n) continue;
    const operationKey = `accrual:${grant.keyPrefix}:${grant.id}:${start.toISOString()}:${version.id}`;
    if (
      await tx.creditOperation.findUnique({
        where: { productId_operationKey: { productId, operationKey } },
      })
    )
      continue;
    const priorBuckets = await tx.creditBucket.findMany({
      where: {
        accountId,
        productId,
        sourceType: grant.sourceType,
        sourceId: grant.id,
        periodStart: start,
      },
      select: { grantedMilli: true },
    });
    const alreadyGranted = priorBuckets.reduce(
      (sum, bucket) => sum + bucket.grantedMilli,
      0n,
    );
    const deltaAmount = amount - alreadyGranted;
    if (deltaAmount <= 0n) continue;
    const rate = await tx.creditRateVersion.findFirst({
      where: {
        productId,
        publishedAt: { not: null },
        effectiveFrom: { lte: now },
      },
      orderBy: [{ effectiveFrom: "desc" }, { version: "desc" }],
    });
    if (!rate) throw new ConflictException({ code: "INVALID_CREDIT_RATE" });
    let wallet = await tx.creditWallet.findUniqueOrThrow({
      where: { accountId_productId: { accountId, productId } },
    });
    if (
      debtPolicy === "forgive_on_renewal" &&
      alreadyGranted === 0n &&
      wallet.debtMilli > 0n
    ) {
      const forgiveKey = `debt_forgive:${grant.keyPrefix}:${grant.id}:${start.toISOString()}:${version.id}`;
      const existingForgive = await tx.creditOperation.findUnique({
        where: {
          productId_operationKey: { productId, operationKey: forgiveKey },
        },
        select: { id: true },
      });
      if (!existingForgive) {
        const forgivenMilli = wallet.debtMilli;
        const forgiveOp = await tx.creditOperation.create({
          data: {
            accountId,
            productId,
            kind: "adjustment",
            operationKey: forgiveKey,
            walletSeq: wallet.lastOperationSeq + 1n,
            balanceAfterMilli: wallet.balanceMilli,
            debtAfterMilli: 0n,
            meta: {
              reason: "forgive_on_renewal",
              forgivenMilli: forgivenMilli.toString(),
            },
          },
        });
        await tx.creditLedgerEntry.create({
          data: {
            accountId,
            productId,
            operationId: forgiveOp.id,
            amountMilli: -forgivenMilli,
            reason: "debt",
            meta: { reason: "forgive_on_renewal" },
          },
        });
        wallet = await tx.creditWallet.update({
          where: { accountId_productId: { accountId, productId } },
          data: {
            debtMilli: 0n,
            lastOperationSeq: { increment: 1 },
            version: { increment: 1 },
          },
        });
      }
    }
    const { repayment, available } = applyCreditGrant(
      deltaAmount,
      wallet.debtMilli,
    );
    if (available > 9223372036854775807n - wallet.balanceMilli)
      throw new ConflictException({ code: "AMOUNT_OUT_OF_RANGE" });
    const operation = await tx.creditOperation.create({
      data: {
        accountId,
        productId,
        kind: "accrual",
        operationKey,
        walletSeq: wallet.lastOperationSeq + 1n,
        balanceAfterMilli: wallet.balanceMilli + available,
        debtAfterMilli: wallet.debtMilli - repayment,
      },
    });
    const bucket = await tx.creditBucket.create({
      data: {
        accountId,
        productId,
        kind: grant.bucketKind,
        grantedMilli: deltaAmount,
        remainingMilli: available,
        expiresAt: end,
        creditRateVersionId: rate.id,
        sourceType: grant.sourceType,
        sourceId: grant.id,
        periodStart: start,
        operationId: operation.id,
      },
    });
    await tx.creditLedgerEntry.create({
      data: {
        accountId,
        productId,
        operationId: operation.id,
        bucketId: bucket.id,
        amountMilli: deltaAmount,
        reason: "accrual",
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
    await tx.creditWallet.update({
      where: { accountId_productId: { accountId, productId } },
      data: {
        balanceMilli: { increment: available },
        debtMilli: { decrement: repayment },
        lastOperationSeq: { increment: 1 },
        version: { increment: 1 },
      },
    });
    accrued = true;
  }
  const currentWallet = await tx.creditWallet.findUniqueOrThrow({
    where: { accountId_productId: { accountId, productId } },
    select: { nextAccrualAt: true },
  });
  if (
    (nextAccrualAt?.getTime() ?? null) !==
    (currentWallet.nextAccrualAt?.getTime() ?? null)
  ) {
    await tx.creditWallet.update({
      where: { accountId_productId: { accountId, productId } },
      data: { nextAccrualAt },
    });
  }
  return { accrued };
}
