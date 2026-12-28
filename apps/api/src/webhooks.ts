import { createHmac, randomBytes } from "node:crypto";
import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import {
  WEBHOOK_SIGNATURE_HEADERS,
  type ProductWebhookEvent,
} from "@billing/contracts";
import { Prisma } from "./generated/prisma/client.js";
import { CredentialsCryptoError, decryptSecret } from "./crypto.js";
import { Database } from "./database.js";
import {
  assertSafeWebhookDestination,
  WebhookUrlError,
  type DnsLookupFn,
} from "./webhook-ssrf.js";

export const WEBHOOK_SECRET_ROTATION_GRACE_MS = 24 * 60 * 60 * 1000;
export const WEBHOOK_MAX_ATTEMPTS = 8;
export const WEBHOOK_BACKOFF_SECONDS = [
  10, 30, 120, 600, 1800, 7200, 21600, 43200,
] as const;
export const WEBHOOK_DELIVERY_TIMEOUT_MS = 10_000;
export const WEBHOOK_CLAIM_LEASE_MS = 60_000;

export function generateWebhookSecret(): string {
  return `whsec_${randomBytes(24).toString("base64url")}`;
}

export function webhookAad(productId: string, endpointId: string): string {
  return `webhook:${productId}:${endpointId}`;
}

export function decryptWebhookSecret(
  ciphertext: string,
  productId: string,
  endpointId: string,
): string {
  try {
    return decryptSecret(ciphertext, webhookAad(productId, endpointId));
  } catch (error) {
    if (error instanceof CredentialsCryptoError) {
      return decryptSecret(ciphertext, `webhook:${productId}`);
    }
    throw error;
  }
}

export function signWebhookHeader(
  id: string,
  timestampSec: number,
  rawBody: string,
  secrets: string[],
): string {
  const signedContent = `${id}.${String(timestampSec)}.${rawBody}`;
  return secrets
    .filter((secret) => secret.length > 0)
    .map(
      (secret) =>
        `v1,${createHmac("sha256", secret).update(signedContent, "utf8").digest("base64")}`,
    )
    .join(" ");
}

function sanitizeDeliveryError(error: unknown): string {
  if (error instanceof WebhookUrlError) {
    return error.code;
  }
  if (error instanceof CredentialsCryptoError) {
    return error.code;
  }
  if (error instanceof Error) {
    const text = error.message || error.name;
    return text.slice(0, 300);
  }
  return "Unknown delivery error";
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  );
}

export interface WebhookDeliveryDeps {
  fetchFn?: typeof fetch;
  lookupFn?: DnsLookupFn;
  now?: () => Date;
}

@Injectable()
export class WebhookOutboxService {
  constructor(@Inject(Database) private readonly db: Database) {}

  async enqueueEvent(
    tx: Prisma.TransactionClient,
    input: {
      productId: string;
      type: ProductWebhookEvent;
      data: Record<string, unknown>;
      dedupeKey?: string;
    },
  ): Promise<{ eventId: string; deliveries: number } | null> {
    const endpoints = await tx.productWebhookEndpoint.findMany({
      where: {
        productId: input.productId,
        status: "active",
        events: { has: input.type },
      },
      select: { id: true },
    });
    if (endpoints.length === 0) return null;

    let event: { id: string };
    try {
      event = await tx.outboxEvent.create({
        data: {
          productId: input.productId,
          type: input.type,
          payload: input.data as Prisma.InputJsonValue,
          ...(input.dedupeKey ? { dedupeKey: input.dedupeKey } : {}),
        },
        select: { id: true },
      });
    } catch (error) {
      if (input.dedupeKey && isUniqueConstraintError(error)) {
        return null;
      }
      throw error;
    }

    await tx.outboxDelivery.createMany({
      data: endpoints.map((endpoint) => ({
        eventId: event.id,
        endpointId: endpoint.id,
        status: "pending" as const,
      })),
      skipDuplicates: true,
    });

    return { eventId: event.id, deliveries: endpoints.length };
  }

  async enqueueAndDeliverTest(
    endpointId: string,
    deps?: WebhookDeliveryDeps,
  ): Promise<{
    eventId: string;
    deliveryId: string;
    status: string;
    lastError: string | null;
  }> {
    const endpoint = await this.db.productWebhookEndpoint.findUnique({
      where: { id: endpointId },
      select: { id: true, productId: true, status: true },
    });
    if (!endpoint) {
      throw new NotFoundException({ code: "WEBHOOK_ENDPOINT_NOT_FOUND" });
    }
    if (endpoint.status !== "active") {
      throw new ConflictException({ code: "WEBHOOK_ENDPOINT_DISABLED" });
    }

    const now = deps?.now?.() ?? new Date();
    const { event, delivery } = await this.db.$transaction(async (tx) => {
      const createdEvent = await tx.outboxEvent.create({
        data: {
          productId: endpoint.productId,
          type: "webhook.test",
          payload: { endpointId: endpoint.id, test: true },
        },
        select: { id: true },
      });
      const createdDelivery = await tx.outboxDelivery.create({
        data: {
          eventId: createdEvent.id,
          endpointId: endpoint.id,
          status: "pending",
          nextAttemptAt: new Date(now.getTime() + WEBHOOK_CLAIM_LEASE_MS),
        },
        select: { id: true },
      });
      return { event: createdEvent, delivery: createdDelivery };
    });

    await this.deliverOne(delivery.id, deps);
    const updated = await this.db.outboxDelivery.findUnique({
      where: { id: delivery.id },
      select: { status: true, lastError: true },
    });

    return {
      eventId: event.id,
      deliveryId: delivery.id,
      status: updated?.status ?? "pending",
      lastError: updated?.lastError ?? null,
    };
  }

  async processPendingDeliveries(
    batchSize = 20,
    deps?: WebhookDeliveryDeps,
  ): Promise<number> {
    const leaseSeconds = Math.ceil(WEBHOOK_CLAIM_LEASE_MS / 1000);
    const claimed = await this.db.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string }>>`
        WITH picked AS (
          SELECT id FROM "OutboxDelivery"
          WHERE status = 'pending' AND "nextAttemptAt" <= NOW()
          ORDER BY "nextAttemptAt" ASC
          FOR UPDATE SKIP LOCKED
          LIMIT ${batchSize}
        )
        UPDATE "OutboxDelivery" d
        SET "nextAttemptAt" = NOW() + make_interval(secs => ${leaseSeconds})
        FROM picked
        WHERE d.id = picked.id
        RETURNING d.id
      `;
      return rows.map((row) => row.id);
    });

    for (const id of claimed) {
      try {
        await this.deliverOne(id, deps);
      } catch {
        // Error state is recorded per delivery inside deliverOne.
      }
    }
    return claimed.length;
  }

  async deliverOne(
    deliveryId: string,
    deps?: WebhookDeliveryDeps,
  ): Promise<void> {
    const now = deps?.now?.() ?? new Date();
    const fetchFn = deps?.fetchFn ?? globalThis.fetch;

    const delivery = await this.db.outboxDelivery.findUnique({
      where: { id: deliveryId },
      include: {
        event: true,
        endpoint: true,
      },
    });
    if (!delivery || delivery.status !== "pending") return;

    const { endpoint, event } = delivery;
    if (endpoint.status !== "active") {
      await this.db.outboxDelivery.update({
        where: { id: delivery.id },
        data: {
          status: "dead",
          lastError: "Endpoint disabled",
        },
      });
      return;
    }

    const nextAttempts = delivery.attempts + 1;
    try {
      const secrets = [
        decryptWebhookSecret(
          endpoint.secretEncrypted,
          endpoint.productId,
          endpoint.id,
        ),
      ];
      if (
        endpoint.previousSecretEncrypted &&
        endpoint.previousSecretExpiresAt &&
        endpoint.previousSecretExpiresAt.getTime() > now.getTime()
      ) {
        secrets.push(
          decryptWebhookSecret(
            endpoint.previousSecretEncrypted,
            endpoint.productId,
            endpoint.id,
          ),
        );
      }

      const rawBody = JSON.stringify({
        id: event.id,
        type: event.type,
        productId: event.productId,
        occurredAt: event.createdAt.toISOString(),
        data: event.payload,
      });
      const timestampSec = Math.floor(now.getTime() / 1000);
      const signature = signWebhookHeader(
        event.id,
        timestampSec,
        rawBody,
        secrets,
      );

      await assertSafeWebhookDestination(endpoint.url, deps?.lookupFn);

      const response = await fetchFn(endpoint.url, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(WEBHOOK_DELIVERY_TIMEOUT_MS),
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "BillingWebhooks/1.0",
          [WEBHOOK_SIGNATURE_HEADERS.id]: event.id,
          [WEBHOOK_SIGNATURE_HEADERS.timestamp]: String(timestampSec),
          [WEBHOOK_SIGNATURE_HEADERS.signature]: signature,
        },
        body: rawBody,
      });

      if (response.ok) {
        await this.db.outboxDelivery.update({
          where: { id: delivery.id },
          data: {
            status: "delivered",
            attempts: nextAttempts,
            deliveredAt: now,
            lastError: null,
          },
        });
        return;
      }

      await this.markFailed(
        delivery.id,
        nextAttempts,
        `HTTP ${response.status}`,
        now,
      );
    } catch (error) {
      await this.markFailed(
        delivery.id,
        nextAttempts,
        sanitizeDeliveryError(error),
        now,
      );
    }
  }

  private async markFailed(
    deliveryId: string,
    attempts: number,
    lastError: string,
    now: Date,
  ): Promise<void> {
    const isDead = attempts >= WEBHOOK_MAX_ATTEMPTS;
    const delaySec =
      WEBHOOK_BACKOFF_SECONDS[
        Math.min(Math.max(attempts - 1, 0), WEBHOOK_BACKOFF_SECONDS.length - 1)
      ]!;
    await this.db.outboxDelivery.update({
      where: { id: deliveryId },
      data: {
        status: isDead ? "dead" : "pending",
        attempts,
        nextAttemptAt: new Date(now.getTime() + delaySec * 1000),
        lastError,
      },
    });
  }

  async retryDelivery(deliveryId: string): Promise<void> {
    const delivery = await this.db.outboxDelivery.findUnique({
      where: { id: deliveryId },
      select: { id: true, status: true },
    });
    if (!delivery) {
      throw new NotFoundException({ code: "WEBHOOK_DELIVERY_NOT_FOUND" });
    }
    if (delivery.status !== "failed" && delivery.status !== "dead") {
      throw new ConflictException({ code: "WEBHOOK_DELIVERY_NOT_RETRYABLE" });
    }
    await this.db.outboxDelivery.update({
      where: { id: deliveryId },
      data: {
        status: "pending",
        attempts: 0,
        nextAttemptAt: new Date(),
        lastError: null,
      },
    });
  }
}
