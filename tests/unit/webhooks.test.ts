import { randomBytes } from "node:crypto";
import {
  WebhookVerificationError,
  signWebhookPayload,
  verifyWebhookSignature,
} from "../../packages/client/src/webhooks.js";
import {
  assertSafeWebhookDestination,
  isBlockedIp,
  validateWebhookUrl,
  WebhookUrlError,
} from "../../apps/api/src/webhook-ssrf.js";
import { encryptSecret } from "../../apps/api/src/crypto.js";
import {
  WEBHOOK_MAX_ATTEMPTS,
  webhookAad,
  WebhookOutboxService,
} from "../../apps/api/src/webhooks.js";
import type { Database } from "../../apps/api/src/database.js";
import { Prisma } from "../../apps/api/src/generated/prisma/client.js";

const origKey = process.env.CREDENTIALS_ENCRYPTION_KEY;
const origVersion = process.env.CREDENTIALS_ENCRYPTION_KEY_VERSION;
const origAllowLocal = process.env.WEBHOOK_ALLOW_INSECURE_LOCAL;

beforeEach(() => {
  process.env.CREDENTIALS_ENCRYPTION_KEY = randomBytes(32).toString("hex");
  process.env.CREDENTIALS_ENCRYPTION_KEY_VERSION = "1";
  delete process.env.WEBHOOK_ALLOW_INSECURE_LOCAL;
});

afterEach(() => {
  if (origKey === undefined) delete process.env.CREDENTIALS_ENCRYPTION_KEY;
  else process.env.CREDENTIALS_ENCRYPTION_KEY = origKey;
  if (origVersion === undefined)
    delete process.env.CREDENTIALS_ENCRYPTION_KEY_VERSION;
  else process.env.CREDENTIALS_ENCRYPTION_KEY_VERSION = origVersion;
  if (origAllowLocal === undefined)
    delete process.env.WEBHOOK_ALLOW_INSECURE_LOCAL;
  else process.env.WEBHOOK_ALLOW_INSECURE_LOCAL = origAllowLocal;
});

describe("webhook signing & verification (SDK)", () => {
  const sampleEnvelope = {
    id: "evt_019a85e0",
    type: "entitlements.changed",
    productId: "019a85e0-1111-7111-8111-111111111111",
    occurredAt: "2026-12-27T12:00:00.000Z",
    data: { accountId: "acc_1", source: "planGrant.create" },
  };
  const payload = JSON.stringify(sampleEnvelope);
  const nowSec = 1_766_836_800;

  test("verifies valid single-secret signature with plain headers and Headers instance", () => {
    const secret = "whsec_primary_secret";
    const sig = signWebhookPayload({
      id: sampleEnvelope.id,
      timestamp: nowSec,
      payload,
      secrets: secret,
    });

    const parsedFromRecord = verifyWebhookSignature({
      payload,
      headers: {
        "Webhook-Id": sampleEnvelope.id,
        "Webhook-Timestamp": String(nowSec),
        "Webhook-Signature": sig,
      },
      secret,
      nowSec,
    });
    expect(parsedFromRecord).toEqual(sampleEnvelope);

    const headers = new Headers({
      "webhook-id": sampleEnvelope.id,
      "webhook-timestamp": String(nowSec),
      "webhook-signature": sig,
    });
    const parsedFromHeaders = verifyWebhookSignature({
      payload: Buffer.from(payload, "utf8"),
      headers,
      secret,
      nowSec,
    });
    expect(parsedFromHeaders).toEqual(sampleEnvelope);
  });

  test("verifies dual-secret signature during rotation window", () => {
    const oldSecret = "whsec_old_secret";
    const newSecret = "whsec_new_secret";
    const sig = signWebhookPayload({
      id: sampleEnvelope.id,
      timestamp: nowSec,
      payload,
      secrets: [newSecret, oldSecret],
    });

    expect(
      verifyWebhookSignature({
        payload,
        headers: {
          "webhook-id": sampleEnvelope.id,
          "webhook-timestamp": String(nowSec),
          "webhook-signature": sig,
        },
        secret: oldSecret,
        nowSec,
      }),
    ).toEqual(sampleEnvelope);

    expect(
      verifyWebhookSignature({
        payload,
        headers: {
          "webhook-id": sampleEnvelope.id,
          "webhook-timestamp": String(nowSec),
          "webhook-signature": sig,
        },
        secret: newSecret,
        nowSec,
      }),
    ).toEqual(sampleEnvelope);
  });

  test("rejects missing headers, invalid/stale timestamps, wrong secret, tampered body, and bad envelope", () => {
    const secret = "whsec_test";
    const sig = signWebhookPayload({
      id: sampleEnvelope.id,
      timestamp: nowSec,
      payload,
      secrets: secret,
    });

    expect(() =>
      verifyWebhookSignature({ payload, headers: {}, secret, nowSec }),
    ).toThrow(new WebhookVerificationError("MISSING_HEADERS"));

    expect(() =>
      verifyWebhookSignature({
        payload,
        headers: {
          "webhook-id": sampleEnvelope.id,
          "webhook-timestamp": "abc",
          "webhook-signature": sig,
        },
        secret,
        nowSec,
      }),
    ).toThrow(new WebhookVerificationError("INVALID_TIMESTAMP"));

    expect(() =>
      verifyWebhookSignature({
        payload,
        headers: {
          "webhook-id": sampleEnvelope.id,
          "webhook-timestamp": String(nowSec),
          "webhook-signature": sig,
        },
        secret,
        nowSec: nowSec + 600,
        toleranceSec: 300,
      }),
    ).toThrow(new WebhookVerificationError("TIMESTAMP_OUT_OF_TOLERANCE"));

    expect(() =>
      verifyWebhookSignature({
        payload,
        headers: {
          "webhook-id": sampleEnvelope.id,
          "webhook-timestamp": String(nowSec),
          "webhook-signature": sig,
        },
        secret: "whsec_wrong",
        nowSec,
      }),
    ).toThrow(new WebhookVerificationError("INVALID_SIGNATURE"));

    expect(() =>
      verifyWebhookSignature({
        payload: `${payload} `,
        headers: {
          "webhook-id": sampleEnvelope.id,
          "webhook-timestamp": String(nowSec),
          "webhook-signature": sig,
        },
        secret,
        nowSec,
      }),
    ).toThrow(new WebhookVerificationError("INVALID_SIGNATURE"));

    const invalidPayload = JSON.stringify({ foo: "bar" });
    const invalidSig = signWebhookPayload({
      id: "evt_bad",
      timestamp: nowSec,
      payload: invalidPayload,
      secrets: secret,
    });
    expect(() =>
      verifyWebhookSignature({
        payload: invalidPayload,
        headers: {
          "webhook-id": "evt_bad",
          "webhook-timestamp": String(nowSec),
          "webhook-signature": invalidSig,
        },
        secret,
        nowSec,
      }),
    ).toThrow(new WebhookVerificationError("INVALID_PAYLOAD"));
  });
});

describe("webhook SSRF protection", () => {
  test("blocks private, loopback, link-local, and metadata IP addresses", () => {
    for (const ip of [
      "127.0.0.1",
      "10.0.0.1",
      "172.16.0.1",
      "192.168.1.1",
      "169.254.169.254",
      "0.0.0.0",
      "::1",
      "fc00::1",
      "fd12::1",
      "fe80::1",
      "::ffff:127.0.0.1",
      "::ffff:169.254.169.254",
    ]) {
      expect(isBlockedIp(ip)).toBe(true);
    }

    expect(isBlockedIp("93.184.216.34")).toBe(false);
    expect(isBlockedIp("2606:2800:220:1:248:1893:25c8:1946")).toBe(false);
  });

  test("validates webhook URLs and allows local HTTP only with explicit env flag", () => {
    expect(
      validateWebhookUrl("https://example.com/webhooks/billing").href,
    ).toBe("https://example.com/webhooks/billing");

    for (const bad of [
      "http://example.com/hook",
      "https://user:pass@example.com/hook",
      "https://localhost/hook",
      "https://127.0.0.1/hook",
      "https://169.254.169.254/latest/meta-data",
      "https://10.0.0.5/hook",
      "https://192.168.1.10/hook",
      "https://[::1]/hook",
      "https://metadata.google.internal/computeMetadata/v1",
      "file:///etc/passwd",
    ]) {
      expect(() => validateWebhookUrl(bad)).toThrow(WebhookUrlError);
    }

    process.env.WEBHOOK_ALLOW_INSECURE_LOCAL = "true";
    expect(validateWebhookUrl("http://localhost:3000/hook").href).toBe(
      "http://localhost:3000/hook",
    );
  });

  test("blocks DNS rebinding destinations resolving to private IPs", async () => {
    await expect(
      assertSafeWebhookDestination(
        "https://evil.example.com/hook",
        async () => [{ address: "127.0.0.1", family: 4 }],
      ),
    ).rejects.toThrow(new WebhookUrlError("WEBHOOK_DESTINATION_BLOCKED"));

    await expect(
      assertSafeWebhookDestination(
        "https://good.example.com/hook",
        async () => [{ address: "93.184.216.34", family: 4 }],
      ),
    ).resolves.toBeInstanceOf(URL);
  });
});

describe("WebhookOutboxService", () => {
  const productId = "019a85e0-1111-7111-8111-111111111111";
  const endpointId = "019a85e0-2222-7222-8222-222222222222";
  const eventId = "019a85e0-3333-7333-8333-333333333333";
  const deliveryId = "019a85e0-4444-7444-8444-444444444444";

  test("enqueueEvent skips when no endpoints match and ignores duplicate dedupeKey", async () => {
    const service = new WebhookOutboxService({} as Database);
    let eventCreateCalls = 0;
    const txNoEndpoints = {
      productWebhookEndpoint: { findMany: async () => [] },
      outboxEvent: {
        create: async () => {
          eventCreateCalls += 1;
          return { id: eventId };
        },
      },
      outboxDelivery: { createMany: async () => ({ count: 0 }) },
    } as unknown as Prisma.TransactionClient;

    await expect(
      service.enqueueEvent(txNoEndpoints, {
        productId,
        type: "entitlements.changed",
        data: { accountId: "acc_1" },
      }),
    ).resolves.toBeNull();
    expect(eventCreateCalls).toBe(0);

    const p2002 = new Prisma.PrismaClientKnownRequestError("Unique", {
      code: "P2002",
      clientVersion: "7.10.1",
    });
    let deliveryCreateCalls = 0;
    const txDup = {
      productWebhookEndpoint: {
        findMany: async () => [{ id: endpointId }],
      },
      outboxEvent: {
        create: async () => {
          throw p2002;
        },
      },
      outboxDelivery: {
        createMany: async () => {
          deliveryCreateCalls += 1;
          return { count: 0 };
        },
      },
    } as unknown as Prisma.TransactionClient;

    await expect(
      service.enqueueEvent(txDup, {
        productId,
        type: "balance.low",
        data: { accountId: "acc_1" },
        dedupeKey: "balance.low:1",
      }),
    ).resolves.toBeNull();
    expect(deliveryCreateCalls).toBe(0);
  });

  test("enqueueEvent creates event and deliveries for subscribed endpoints", async () => {
    const service = new WebhookOutboxService({} as Database);
    let deliveryCreateCalls = 0;
    const tx = {
      productWebhookEndpoint: {
        findMany: async () => [{ id: endpointId }, { id: "ep-2" }],
      },
      outboxEvent: { create: async () => ({ id: eventId }) },
      outboxDelivery: {
        createMany: async () => {
          deliveryCreateCalls += 1;
          return { count: 2 };
        },
      },
    } as unknown as Prisma.TransactionClient;

    const result = await service.enqueueEvent(tx, {
      productId,
      type: "entitlements.changed",
      data: { accountId: "acc_1" },
    });
    expect(result).toEqual({ eventId, deliveries: 2 });
    expect(deliveryCreateCalls).toBe(1);
  });

  test("deliverOne signs with current + valid previous secret and marks delivered on 200", async () => {
    const currentSecret = "whsec_current_123456";
    const previousSecret = "whsec_previous_123456";
    const now = new Date("2026-12-27T12:00:00.000Z");

    const updates: unknown[] = [];
    const db = {
      outboxDelivery: {
        findUnique: async () => ({
          id: deliveryId,
          status: "pending",
          attempts: 0,
          event: {
            id: eventId,
            productId,
            type: "entitlements.changed",
            payload: { accountId: "acc_1" },
            createdAt: now,
          },
          endpoint: {
            id: endpointId,
            productId,
            url: "https://hooks.example.com/billing",
            status: "active",
            secretEncrypted: encryptSecret(
              currentSecret,
              webhookAad(productId, endpointId),
            ).ciphertext,
            previousSecretEncrypted: encryptSecret(
              previousSecret,
              `webhook:${productId}`,
            ).ciphertext, // also exercises legacy AAD fallback
            previousSecretExpiresAt: new Date(now.getTime() + 60_000),
          },
        }),
        update: async (args: unknown) => {
          updates.push(args);
          return {};
        },
      },
    } as unknown as Database;

    let capturedHeaders: Record<string, string> = {};
    let capturedBody = "";
    const fetchFn = (async (
      _url: string | URL | Request,
      init?: RequestInit,
    ) => {
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      capturedBody = String(init?.body ?? "");
      return new Response("ok", { status: 200 });
    }) as unknown as typeof fetch;

    const service = new WebhookOutboxService(db);
    await service.deliverOne(deliveryId, {
      fetchFn,
      lookupFn: async () => [{ address: "93.184.216.34", family: 4 }],
      now: () => now,
    });

    const nowSec = Math.floor(now.getTime() / 1000);
    expect(
      verifyWebhookSignature({
        payload: capturedBody,
        headers: capturedHeaders,
        secret: currentSecret,
        nowSec,
      }).id,
    ).toBe(eventId);
    expect(
      verifyWebhookSignature({
        payload: capturedBody,
        headers: capturedHeaders,
        secret: previousSecret,
        nowSec,
      }).id,
    ).toBe(eventId);

    expect(updates[updates.length - 1]).toEqual({
      where: { id: deliveryId },
      data: {
        status: "delivered",
        attempts: 1,
        deliveredAt: now,
        lastError: null,
      },
    });
  });

  test("deliverOne drops expired previous secret, backs off on 500, and marks dead on max attempts", async () => {
    const currentSecret = "whsec_current_123456";
    const previousSecret = "whsec_expired_123456";
    const now = new Date("2026-12-27T12:00:00.000Z");

    const updates: unknown[] = [];
    let attempts = 0;
    const db = {
      outboxDelivery: {
        findUnique: async () => ({
          id: deliveryId,
          status: "pending",
          attempts,
          event: {
            id: eventId,
            productId,
            type: "entitlements.changed",
            payload: { accountId: "acc_1" },
            createdAt: now,
          },
          endpoint: {
            id: endpointId,
            productId,
            url: "https://hooks.example.com/billing",
            status: "active",
            secretEncrypted: encryptSecret(
              currentSecret,
              webhookAad(productId, endpointId),
            ).ciphertext,
            previousSecretEncrypted: encryptSecret(
              previousSecret,
              webhookAad(productId, endpointId),
            ).ciphertext,
            previousSecretExpiresAt: new Date(now.getTime() - 1000),
          },
        }),
        update: async (args: unknown) => {
          updates.push(args);
          return {};
        },
      },
    } as unknown as Database;

    let capturedHeaders: Record<string, string> = {};
    let capturedBody = "";
    const fetchFn = (async (
      _url: string | URL | Request,
      init?: RequestInit,
    ) => {
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      capturedBody = String(init?.body ?? "");
      return new Response("err", { status: 500 });
    }) as unknown as typeof fetch;

    const service = new WebhookOutboxService(db);
    await service.deliverOne(deliveryId, {
      fetchFn,
      lookupFn: async () => [{ address: "93.184.216.34", family: 4 }],
      now: () => now,
    });

    const nowSec = Math.floor(now.getTime() / 1000);
    expect(() =>
      verifyWebhookSignature({
        payload: capturedBody,
        headers: capturedHeaders,
        secret: previousSecret,
        nowSec,
      }),
    ).toThrow(WebhookVerificationError);

    expect(updates[updates.length - 1]).toEqual({
      where: { id: deliveryId },
      data: expect.objectContaining({
        status: "pending",
        attempts: 1,
        lastError: "HTTP 500",
      }),
    });

    attempts = WEBHOOK_MAX_ATTEMPTS - 1;
    await service.deliverOne(deliveryId, {
      fetchFn,
      lookupFn: async () => [{ address: "93.184.216.34", family: 4 }],
      now: () => now,
    });
    expect(updates[updates.length - 1]).toEqual({
      where: { id: deliveryId },
      data: expect.objectContaining({
        status: "dead",
        attempts: WEBHOOK_MAX_ATTEMPTS,
        lastError: "HTTP 500",
      }),
    });
  });

  test("deliverOne marks delivery dead immediately when endpoint is disabled", async () => {
    const updates: unknown[] = [];
    const db = {
      outboxDelivery: {
        findUnique: async () => ({
          id: deliveryId,
          status: "pending",
          attempts: 0,
          event: {
            id: eventId,
            productId,
            type: "entitlements.changed",
            payload: {},
            createdAt: new Date(),
          },
          endpoint: {
            id: endpointId,
            productId,
            url: "https://hooks.example.com/billing",
            status: "disabled",
            secretEncrypted: "",
            previousSecretEncrypted: null,
            previousSecretExpiresAt: null,
          },
        }),
        update: async (args: unknown) => {
          updates.push(args);
          return {};
        },
      },
    } as unknown as Database;

    const service = new WebhookOutboxService(db);
    await service.deliverOne(deliveryId);
    expect(updates[updates.length - 1]).toEqual({
      where: { id: deliveryId },
      data: {
        status: "dead",
        lastError: "Endpoint disabled",
      },
    });
  });

  test("enqueueAndDeliverTest rejects disabled endpoints", async () => {
    const db = {
      productWebhookEndpoint: {
        findUnique: async () => ({
          id: endpointId,
          productId,
          status: "disabled",
        }),
      },
    } as unknown as Database;

    const service = new WebhookOutboxService(db);
    await expect(
      service.enqueueAndDeliverTest(endpointId),
    ).rejects.toMatchObject({
      response: { code: "WEBHOOK_ENDPOINT_DISABLED" },
    });
  });

  test("enqueueAndDeliverTest sets claim lease on created delivery", async () => {
    const now = new Date("2026-12-28T12:00:00.000Z");
    let createdDeliveryData: Record<string, unknown> | undefined;
    const db = {
      productWebhookEndpoint: {
        findUnique: async () => ({
          id: endpointId,
          productId,
          status: "active",
        }),
      },
      $transaction: async (
        fn: (tx: Record<string, unknown>) => Promise<unknown>,
      ) =>
        fn({
          outboxEvent: {
            create: async () => ({ id: eventId }),
          },
          outboxDelivery: {
            create: async (args: { data: Record<string, unknown> }) => {
              createdDeliveryData = args.data;
              return { id: deliveryId };
            },
          },
        }),
      outboxDelivery: {
        findUnique: async () => ({ status: "delivered", lastError: null }),
      },
    } as unknown as Database;

    const service = new WebhookOutboxService(db);
    service.deliverOne = async () => {};
    const result = await service.enqueueAndDeliverTest(endpointId, {
      now: () => now,
    });
    expect(result).toEqual({
      eventId,
      deliveryId,
      status: "delivered",
      lastError: null,
    });
    expect(createdDeliveryData?.nextAttemptAt).toBeInstanceOf(Date);
    expect(
      (createdDeliveryData?.nextAttemptAt as Date).getTime(),
    ).toBeGreaterThan(now.getTime());
  });
});
