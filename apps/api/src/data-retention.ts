import { Prisma } from "./generated/prisma/client.js";
import type { Database } from "./database.js";

const DAY_MS = 86_400_000;

export async function cleanUpTechnicalData(db: Database, now = new Date()) {
  const monthAgo = new Date(now.getTime() - 30 * DAY_MS);
  const quarterAgo = new Date(now.getTime() - 90 * DAY_MS);

  await db.outboxEvent.deleteMany({
    where: {
      createdAt: { lt: monthAgo },
      deliveries: {
        every: {
          OR: [
            { status: "delivered", deliveredAt: { lt: monthAgo } },
            { status: "dead", nextAttemptAt: { lt: monthAgo } },
          ],
        },
      },
    },
  });
  await db.mailOutbox.deleteMany({
    where: {
      OR: [
        { status: "delivered", sentAt: { lt: monthAgo } },
        { status: "dead", nextAttemptAt: { lt: monthAgo } },
      ],
    },
  });
  await db.billingWebhookEvent.updateMany({
    where: {
      receivedAt: { lt: monthAgo },
      payloadPurgedAt: null,
      status: { in: ["processed", "ignored"] },
    },
    data: { payload: Prisma.DbNull, payloadPurgedAt: now },
  });
  await db.checkoutSession.updateMany({
    where: { status: "pending", expiresAt: { lte: now } },
    data: { status: "expired" },
  });
  await db.quotaReservation.updateMany({
    where: { status: "open", expiresAt: { lte: now } },
    data: { status: "expired", closedAt: now },
  });
  await db.quotaReservation.deleteMany({
    where: {
      status: { in: ["expired", "released"] },
      closedAt: { lt: quarterAgo },
    },
  });
  await db.checkoutSession.deleteMany({
    where: {
      status: { in: ["expired", "failed"] },
      expiresAt: { lt: quarterAgo },
      purchase: null,
    },
  });
  await db.referralClick.deleteMany({
    where: { createdAt: { lt: quarterAgo } },
  });
  await db.adminTask.deleteMany({
    where: {
      status: { in: ["resolved", "dismissed"] },
      resolvedAt: { lt: quarterAgo },
    },
  });
}
