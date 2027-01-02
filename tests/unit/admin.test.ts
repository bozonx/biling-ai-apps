import { AdminController } from "../../apps/api/src/admin-controller.js";
import { StaffAccess } from "../../apps/api/src/staff.js";
import type { Database } from "../../apps/api/src/database.js";
import type { WalletService } from "../../apps/api/src/wallet.js";

test("staff access fails closed without an OIDC token", async () => {
  await expect(
    new StaffAccess({} as Database).authorize(undefined),
  ).rejects.toThrow();
});

test("catalog writes require write permission before accessing the database", async () => {
  let writePermission: boolean | undefined;
  const staff = {
    authorize: async (_header: unknown, write?: boolean) => {
      writePermission = write;
      throw new Error("denied");
    },
  } as unknown as StaffAccess;
  const controller = new AdminController(
    {} as Database,
    {} as WalletService,
    staff,
  );
  await expect(
    controller.change("Bearer viewer", {
      action: "product",
      code: "test",
      name: "Test",
    }),
  ).rejects.toThrow("denied");
  expect(writePermission).toBe(true);
});

test("JWT validation rejects untrusted claims and enforces staff roles", async () => {
  const { createServer } = await import("node:http");
  const { generateKeyPair, exportJWK, SignJWT } = await import("jose");
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = await exportJWK(publicKey);
  const server = createServer((_req, res) => {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ keys: [{ ...jwk, kid: "test", alg: "RS256" }] }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing server address");
  const previous = {
    issuer: process.env.STAFF_OIDC_ISSUER,
    audience: process.env.STAFF_OIDC_AUDIENCE,
    jwks: process.env.STAFF_OIDC_JWKS_URL,
  };
  process.env.STAFF_OIDC_ISSUER = "https://staff.example";
  process.env.STAFF_OIDC_AUDIENCE = "billing";
  process.env.STAFF_OIDC_JWKS_URL = `http://127.0.0.1:${address.port}`;
  let role = "viewer";
  const staff = new StaffAccess({
    identityBinding: {
      findUnique: async () => ({
        identityId: "staff",
        deletedAt: null,
        identity: { deletedAt: null },
      }),
    },
    staffRole: { findMany: async () => [{ role }] },
  } as unknown as Database);
  const sign = (audience: string) =>
    new SignJWT({})
      .setProtectedHeader({ alg: "RS256", kid: "test" })
      .setSubject("user")
      .setIssuer("https://staff.example")
      .setAudience(audience)
      .setExpirationTime("5m")
      .sign(privateKey);
  try {
    const token = `Bearer ${await sign("billing")}`;
    expect(await staff.authorize(token)).toBe("staff");
    await expect(staff.authorize(token, true)).rejects.toThrow();
    role = "admin";
    expect(await staff.authorize(token, true)).toBe("staff");
    expect(await staff.authorize(token, "catalog:write")).toBe("staff");
    expect(await staff.authorize(token, "integrations:write")).toBe("staff");
    await expect(staff.authorize(token, "analytics:read")).rejects.toThrow();
    await expect(staff.authorize(token, "staff:manage")).rejects.toThrow();

    role = "analyst";
    expect(await staff.authorize(token, "analytics:read")).toBe("staff");
    expect(await staff.authorize(token, "catalog:read")).toBe("staff");
    expect(await staff.authorize(token, "customers:read")).toBe("staff");
    await expect(staff.authorize(token, "catalog:write")).rejects.toThrow();
    await expect(staff.authorize(token, "integrations:read")).rejects.toThrow();
    await expect(staff.authorize(token, "customers:write")).rejects.toThrow();

    role = "support";
    expect(await staff.authorize(token, "customers:write")).toBe("staff");
    await expect(staff.authorize(token, "catalog:write")).rejects.toThrow();
    await expect(staff.authorize(token, "analytics:read")).rejects.toThrow();

    role = "owner";
    expect(await staff.authorize(token, "analytics:read")).toBe("staff");
    expect(await staff.authorize(token, "catalog:write")).toBe("staff");
    expect(await staff.authorize(token, "staff:manage")).toBe("staff");
    await expect(
      staff.authorize(`Bearer ${await sign("other")}`),
    ).rejects.toThrow();
  } finally {
    for (const [key, value] of Object.entries({
      STAFF_OIDC_ISSUER: previous.issuer,
      STAFF_OIDC_AUDIENCE: previous.audience,
      STAFF_OIDC_JWKS_URL: previous.jwks,
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test("publication only transitions a draft and rejects past effective dates", async () => {
  const calls: unknown[] = [];
  const tx = {
    creditRateVersion: {
      updateMany: async (args: unknown) => {
        calls.push(args);
        return { count: 1 };
      },
    },
    adminAuditLog: { create: async () => ({}) },
  };
  const controller = new AdminController(
    {
      $transaction: async (fn: (value: unknown) => unknown) => fn(tx),
    } as unknown as Database,
    {} as WalletService,
    { authorize: async () => "staff" } as unknown as StaffAccess,
  );
  const id = "019a85e0-1111-7111-8111-111111111111";
  await controller.change("Bearer staff", {
    action: "publish",
    target: "rate",
    id,
    effectiveFrom: "2099-01-01T00:00:00Z",
  });
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ where: { id, publishedAt: null } });
  await expect(
    controller.change("Bearer staff", {
      action: "publish",
      target: "rate",
      id,
      effectiveFrom: "2000-01-01T00:00:00Z",
    }),
  ).rejects.toThrow();
  expect(calls).toHaveLength(1);
});

test("dev-admin access authorizes in development when dev account is enabled and rejects in production", async () => {
  const upserted: unknown[] = [];
  const db = {
    identity: {
      upsert: async (args: unknown) => {
        upserted.push(args);
        return {};
      },
    },
    staffRole: {
      upsert: async (args: unknown) => {
        upserted.push(args);
        return {};
      },
    },
  } as unknown as Database;
  const staff = new StaffAccess(db);

  const prevDev = process.env.DEV_ACCOUNT_ENABLED;
  const prevEnv = process.env.NODE_ENV;

  try {
    process.env.DEV_ACCOUNT_ENABLED = "true";
    process.env.NODE_ENV = "development";

    const actor = await staff.authorize("Bearer dev-admin", true);
    expect(actor).toBe("0193a000-0000-7000-8000-000000000004");
    expect(upserted).toHaveLength(2);

    process.env.NODE_ENV = "production";
    await expect(staff.authorize("Bearer dev-admin", true)).rejects.toThrow();

    process.env.NODE_ENV = "development";
    process.env.DEV_ACCOUNT_ENABLED = "false";
    await expect(staff.authorize("Bearer dev-admin", true)).rejects.toThrow();
  } finally {
    if (prevDev === undefined) delete process.env.DEV_ACCOUNT_ENABLED;
    else process.env.DEV_ACCOUNT_ENABLED = prevDev;
    if (prevEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevEnv;
  }
});

test("supports limitPolicy update, entitlementKey CRUD, and resolveTask actions", async () => {
  const updated: unknown[] = [];
  const created: unknown[] = [];
  const tx = {
    limitPolicy: {
      findUnique: async () => ({
        isActive: true,
        id: "019a85e0-2222-7222-8222-222222222222",
      }),
      update: async (args: unknown) => {
        updated.push(["limitPolicy", args]);
        return { id: "019a85e0-2222-7222-8222-222222222222" };
      },
    },
    productEntitlementKey: {
      create: async (args: unknown) => {
        created.push(["entitlementKey", args]);
        return { id: "019a85e0-3333-7333-8333-333333333333" };
      },
    },
    adminTask: {
      findUniqueOrThrow: async () => ({ kind: "test", status: "open" }),
      update: async (args: unknown) => {
        updated.push(["adminTask", args]);
        return { id: "019a85e0-4444-7444-8444-444444444444" };
      },
    },
    adminAuditLog: { create: async () => ({}) },
  };
  const controller = new AdminController(
    {
      $transaction: async (fn: (value: unknown) => unknown) => fn(tx),
    } as unknown as Database,
    {} as WalletService,
    { authorize: async () => "staff" } as unknown as StaffAccess,
  );

  await controller.change("Bearer staff", {
    action: "updateLimitPolicy",
    id: "019a85e0-2222-7222-8222-222222222222",
    isActive: false,
    max: "500",
  });
  await controller.change("Bearer staff", {
    action: "entitlementKey",
    productId: "019a85e0-1111-7111-8111-111111111111",
    key: "ai.tier",
    type: "enum",
    merge: "max",
    enumValues: ["free", "pro"],
    keepOnReadOnly: false,
  });
  await controller.change("Bearer staff", {
    action: "resolveTask",
    id: "019a85e0-4444-7444-8444-444444444444",
    status: "resolved",
  });

  expect(created).toHaveLength(1);
  expect(updated).toHaveLength(2);
});

test("clears defaultModelId on unassignment and blocks disabling a default model", async () => {
  const clearedDefaults: unknown[] = [];
  let usageEventCount = 0;
  const modelId = "019a85e0-5555-7555-8555-555555555555";
  const productId = "019a85e0-1111-7111-8111-111111111111";
  const tx = {
    aiModel: {
      findUnique: async () => ({
        id: modelId,
        provider: "openai",
        model: "gpt-4o-mini",
        variant: "standard",
        kind: "llm",
        status: "active",
        _count: { priceVersions: 0, holds: 0, products: 1, features: 1 },
      }),
      update: async () => ({ id: modelId }),
    },
    productAiModel: {
      delete: async () => ({}),
    },
    productFeature: {
      updateMany: async (args: unknown) => {
        clearedDefaults.push(args);
        return { count: 1 };
      },
    },
    creditHold: { count: async () => 0 },
    usageEvent: { count: async () => usageEventCount },
    adminAuditLog: { create: async () => ({}) },
  };
  const controller = new AdminController(
    {
      $transaction: async (fn: (value: unknown) => unknown) => fn(tx),
    } as unknown as Database,
    {} as WalletService,
    { authorize: async () => "staff" } as unknown as StaffAccess,
  );

  // Changing identity on a model assigned to a product is rejected
  await expect(
    controller.change("Bearer staff", {
      action: "updateAiModel",
      id: modelId,
      provider: "anthropic",
    }),
  ).rejects.toThrow();

  await expect(
    controller.change("Bearer staff", {
      action: "updateAiModel",
      id: modelId,
      status: "disabled",
    }),
  ).rejects.toMatchObject({ response: { code: "MODEL_IS_DEFAULT" } });
  expect(clearedDefaults).toHaveLength(0);

  // Unassigning a model from a product clears defaultModelId for that product
  await controller.change("Bearer staff", {
    action: "delete",
    target: "productAiModel",
    productId,
    modelId,
  });
  expect(clearedDefaults).toHaveLength(1);
  expect(clearedDefaults[0]).toEqual({
    where: { productId, defaultModelId: modelId },
    data: { defaultModelId: null },
  });

  // Unassigning a model with usage history is blocked
  usageEventCount = 1;
  await expect(
    controller.change("Bearer staff", {
      action: "delete",
      target: "productAiModel",
      productId,
      modelId,
    }),
  ).rejects.toMatchObject({ response: { code: "PRODUCT_MODEL_IN_USE" } });
});

test("webhookEndpoint validates URL, deduplicates events, stores keyHint, blocks delete with deliveries, and rotates secret", async () => {
  const { randomBytes } = await import("node:crypto");
  const { decryptSecret } = await import("../../apps/api/src/crypto.js");
  const origKey = process.env.CREDENTIALS_ENCRYPTION_KEY;
  const origVersion = process.env.CREDENTIALS_ENCRYPTION_KEY_VERSION;
  const origAllowLocal = process.env.WEBHOOK_ALLOW_INSECURE_LOCAL;
  process.env.CREDENTIALS_ENCRYPTION_KEY = randomBytes(32).toString("hex");
  process.env.CREDENTIALS_ENCRYPTION_KEY_VERSION = "1";
  delete process.env.WEBHOOK_ALLOW_INSECURE_LOCAL;

  try {
    const productId = "019a85e0-1111-7111-8111-111111111111";
    let storedEndpoint: Record<string, unknown> | null = null;
    let deliveryCount = 0;

    const tx = {
      productWebhookEndpoint: {
        create: async ({ data }: { data: Record<string, unknown> }) => {
          storedEndpoint = { ...data };
          return { id: data.id };
        },
        findUnique: async () => storedEndpoint,
        update: async ({ data }: { data: Record<string, unknown> }) => {
          storedEndpoint = { ...(storedEndpoint ?? {}), ...data };
          return storedEndpoint;
        },
        delete: async () => storedEndpoint,
      },
      outboxDelivery: {
        count: async () => deliveryCount,
      },
      adminAuditLog: { create: async () => ({}) },
    };

    const controller = new AdminController(
      {
        $transaction: async (fn: (value: unknown) => unknown) => fn(tx),
      } as unknown as Database,
      {} as WalletService,
      { authorize: async () => "staff" } as unknown as StaffAccess,
    );

    // Rejects unsafe/SSRF URL
    await expect(
      controller.change("Bearer staff", {
        action: "webhookEndpoint",
        productId,
        url: "http://127.0.0.1/hook",
        events: ["entitlements.changed"],
      }),
    ).rejects.toThrow();

    // Creates with deduplicated events, UUID-bound AAD, keyHint, keyVersion
    const created = (await controller.change("Bearer staff", {
      action: "webhookEndpoint",
      productId,
      url: "https://hooks.example.com/billing",
      events: ["entitlements.changed", "entitlements.changed", "balance.low"],
    })) as { id: string; secret: string };

    expect(created.secret.startsWith("whsec_")).toBe(true);
    expect(storedEndpoint).toBeTruthy();
    expect(storedEndpoint!.events).toEqual([
      "entitlements.changed",
      "balance.low",
    ]);
    expect(storedEndpoint!.keyVersion).toBe(1);
    expect(typeof storedEndpoint!.keyHint).toBe("string");
    expect(
      decryptSecret(
        String(storedEndpoint!.secretEncrypted),
        `webhook:${productId}:${created.id}`,
      ),
    ).toBe(created.secret);

    // Blocks delete when deliveries exist
    deliveryCount = 3;
    await expect(
      controller.change("Bearer staff", {
        action: "delete",
        target: "webhookEndpoint",
        id: created.id,
      }),
    ).rejects.toThrow();

    // Allows secret rotation and preserves previous encrypted secret with expiry
    const rotated = (await controller.rotateWebhookSecret(
      "Bearer staff",
      created.id,
    )) as {
      id: string;
      secret: string;
      keyHint: string;
      keyVersion: number;
      previousSecretExpiresAt: string;
    };
    expect(rotated.secret.startsWith("whsec_")).toBe(true);
    expect(rotated.secret).not.toBe(created.secret);
    expect(storedEndpoint!.previousSecretEncrypted).toBeTruthy();
    expect(storedEndpoint!.previousSecretExpiresAt).toBeInstanceOf(Date);
    expect(
      decryptSecret(
        String(storedEndpoint!.secretEncrypted),
        `webhook:${productId}:${created.id}`,
      ),
    ).toBe(rotated.secret);
    expect(
      decryptSecret(
        String(storedEndpoint!.previousSecretEncrypted),
        `webhook:${productId}:${created.id}`,
      ),
    ).toBe(created.secret);
  } finally {
    if (origKey === undefined) delete process.env.CREDENTIALS_ENCRYPTION_KEY;
    else process.env.CREDENTIALS_ENCRYPTION_KEY = origKey;
    if (origVersion === undefined)
      delete process.env.CREDENTIALS_ENCRYPTION_KEY_VERSION;
    else process.env.CREDENTIALS_ENCRYPTION_KEY_VERSION = origVersion;
    if (origAllowLocal === undefined)
      delete process.env.WEBHOOK_ALLOW_INSECURE_LOCAL;
    else process.env.WEBHOOK_ALLOW_INSECURE_LOCAL = origAllowLocal;
  }
});

test("usage endpoint filters by productId, accountId, traceId, status, limit, and before", async () => {
  const captured: Array<Record<string, unknown>> = [];
  const controller = new AdminController(
    {
      usageEvent: {
        findMany: async (args: Record<string, unknown>) => {
          captured.push(args);
          return [];
        },
      },
    } as unknown as Database,
    {} as WalletService,
    { authorize: async () => "staff" } as unknown as StaffAccess,
  );

  const productId = "019a85e0-1111-7111-8111-111111111111";
  const accountId = "019a85e0-2222-7222-8222-222222222222";
  const before = "2026-12-31T12:00:00.000Z";

  await controller.usage(
    "Bearer staff",
    productId,
    accountId,
    "trace-abc",
    "openrouter",
    "ok",
    "50",
    before,
  );

  expect(captured).toHaveLength(1);
  expect(captured[0]).toEqual({
    where: {
      productId,
      accountId,
      traceId: "trace-abc",
      provider: "openrouter",
      status: "ok",
      occurredAt: { lt: new Date(before) },
    },
    take: 50,
    orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
  });

  await expect(
    controller.usage("Bearer staff", "not-a-uuid"),
  ).rejects.toThrow();
});
