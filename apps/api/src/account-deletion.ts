import { ConflictException, NotFoundException } from "@nestjs/common";
import { Prisma } from "./generated/prisma/client.js";

export async function lockBillingAccount(
  tx: Prisma.TransactionClient,
  accountId: string,
) {
  await tx.$queryRaw`SELECT "id" FROM "BillingAccount" WHERE "id" = ${accountId}::uuid FOR UPDATE`;
  const account = await tx.billingAccount.findUnique({
    where: { id: accountId },
  });
  if (!account) throw new NotFoundException({ code: "ACCOUNT_NOT_FOUND" });
  return account;
}

export async function requireWritableAccount(
  tx: Prisma.TransactionClient,
  accountId: string,
) {
  const account = await lockBillingAccount(tx, accountId);
  if (account.status === "deleted") {
    throw new ConflictException({ code: "ACCOUNT_DELETED" });
  }
  return account;
}

export async function deleteBillingAccount(
  tx: Prisma.TransactionClient,
  accountId: string,
  actorIdentityId: string,
) {
  const existing = await lockBillingAccount(tx, accountId);
  if (existing.status === "deleted") {
    return { updated: existing, deletedNow: false };
  }

  const now = new Date();
  const updated = await tx.billingAccount.update({
    where: { id: accountId },
    data: {
      status: "deleted",
      deletedAt: now,
      email: null,
      emailVerifiedAt: null,
      country: null,
      ...(existing.kind === "personal" ? { externalRef: null } : {}),
      reviewFlag: false,
    },
  });

  if (existing.ownerIdentityId && existing.kind === "personal") {
    await tx.identityBinding.updateMany({
      where: { identityId: existing.ownerIdentityId, deletedAt: null },
      data: { issuer: null, subject: null, deletedAt: now },
    });
    await tx.identity.update({
      where: { id: existing.ownerIdentityId },
      data: { displayName: null, deletedAt: now },
    });
  }

  // Keep provider references available to operations until the provider confirms
  // cancellation and erasure. Subscription and payment IDs still reconcile refunds.
  const customers = await tx.accountCustomer.findMany({
    where: {
      accountId,
      source: { not: "manual" },
      externalCustomerId: { not: null },
    },
    select: { source: true, externalCustomerId: true },
  });
  const subscriptions = await tx.subscription.findMany({
    where: { accountId, source: { not: "manual" } },
    select: {
      source: true,
      externalSubscriptionId: true,
      externalCustomerId: true,
      status: true,
    },
  });
  if (customers.length || subscriptions.length) {
    await tx.adminTask.create({
      data: {
        kind: "account_provider_erasure",
        dedupeKey: `account-provider-erasure:${accountId}`,
        accountId,
        details: { customers, subscriptions },
      },
    });
  }
  await tx.accountCustomer.updateMany({
    where: { accountId },
    data: { externalCustomerId: null },
  });
  await tx.subscription.updateMany({
    where: { accountId },
    data: { externalCustomerId: null },
  });
  await tx.subscription.updateMany({
    where: { accountId, source: "manual", status: { not: "expired" } },
    data: { status: "expired", endedAt: now },
  });
  await tx.checkoutSession.updateMany({
    where: { accountId },
    data: { returnUrl: null },
  });
  await tx.checkoutSession.updateMany({
    where: { accountId, status: "pending" },
    data: { status: "expired" },
  });
  await tx.partner.updateMany({
    where: { accountId, disabledAt: null },
    data: { disabledAt: now },
  });
  await tx.referralCode.updateMany({
    where: { partner: { accountId }, disabledAt: null },
    data: { disabledAt: now },
  });
  await tx.mailOutbox.deleteMany({ where: { accountId } });
  await tx.accountProviderCredential.deleteMany({ where: { accountId } });
  await tx.billingWebhookEvent.updateMany({
    where: { accountId },
    data: { payload: Prisma.DbNull, payloadPurgedAt: now },
  });
  await tx.adminAuditLog.create({
    data: {
      actorIdentityId,
      action: "account.delete",
      targetType: "BillingAccount",
      targetId: accountId,
      before: { status: existing.status },
      after: { status: "deleted", deletedAt: now.toISOString() },
    },
  });
  return { updated, deletedNow: true };
}
