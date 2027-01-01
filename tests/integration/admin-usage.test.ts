import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { PrismaPg } from "@prisma/adapter-pg";
import { AdminController } from "../../apps/api/src/admin-controller.js";
import type { Database } from "../../apps/api/src/database.js";
import { PrismaClient } from "../../apps/api/src/generated/prisma/client.js";
import type { StaffAccess } from "../../apps/api/src/staff.js";
import type { WalletService } from "../../apps/api/src/wallet.js";

test("product ordering persists for the entire catalog", async () => {
  const postgres = await new PostgreSqlContainer("postgres:18-alpine").start();
  const connectionString = postgres.getConnectionUri();
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  try {
    execFileSync("pnpm", ["db:deploy"], {
      env: { ...process.env, DATABASE_URL: connectionString },
      stdio: "pipe",
    });
    const identity = await db.identity.create({ data: {} });
    const permissions: unknown[] = [];
    const admin = new AdminController(
      db as Database,
      {} as WalletService,
      {
        authorize: async (_header: unknown, permission: unknown) => {
          permissions.push(permission);
          return identity.id;
        },
      } as unknown as StaffAccess,
    );
    const active = await db.product.create({
      data: { code: "first", name: "First", createdAt: new Date("2026-01-02") },
    });
    const disabled = await db.product.create({
      data: {
        code: "second",
        name: "Second",
        status: "disabled",
        createdAt: new Date("2026-01-01"),
      },
    });
    await expect(admin.catalog()).resolves.toMatchObject({
      products: [{ id: active.id }, { id: disabled.id }],
    });

    const productIds = [disabled.id, active.id];
    await expect(
      admin.reorderProducts(undefined, { productIds }),
    ).resolves.toEqual({
      productIds,
    });
    expect(permissions.at(-1)).toBe("catalog:write");

    const created = await db.product.create({
      data: { code: "third", name: "Third" },
    });
    await expect(
      admin.reorderProducts(undefined, { productIds }),
    ).rejects.toMatchObject({
      status: 409,
    });
    await expect(admin.catalog()).resolves.toMatchObject({
      products: [
        { id: disabled.id, status: "disabled" },
        { id: active.id },
        { id: created.id },
      ],
    });
  } finally {
    await db.$disconnect();
    await postgres.stop();
  }
}, 120000);

test("bundle publication locks its scope and usage pages include events sharing a timestamp", async () => {
  const postgres = await new PostgreSqlContainer("postgres:18-alpine").start();
  const connectionString = postgres.getConnectionUri();
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  try {
    execFileSync("pnpm", ["db:deploy"], {
      env: { ...process.env, DATABASE_URL: connectionString },
      stdio: "pipe",
    });
    const identity = await db.identity.create({ data: {} });
    const admin = new AdminController(
      db as Database,
      {} as WalletService,
      { authorize: async () => identity.id } as unknown as StaffAccess,
    );
    const product = await db.product.create({
      data: { code: "usage", name: "Usage" },
    });
    const plan = await db.plan.create({
      data: {
        code: "bundle",
        name: "Bundle",
        kind: "bundle",
        productScope: [product.code, "secondary"],
      },
    });
    const when = new Date(Date.now() - 1000);
    const draft = await db.planVersion.create({
      data: { planId: plan.id, version: 1, effectiveFrom: when },
    });
    await admin.change(undefined, {
      action: "updatePlan",
      id: plan.id,
      productScope: [product.code, "replacement", "third"],
    });
    await admin.change(undefined, {
      action: "updatePlan",
      id: plan.id,
      productScope: [product.code, "replacement"],
    });
    await admin.change(undefined, {
      action: "publish",
      target: "version",
      id: draft.id,
    });
    await expect(
      admin.change(undefined, {
        action: "updatePlan",
        id: plan.id,
        productScope: [product.code, "other"],
      }),
    ).rejects.toMatchObject({
      response: { code: "PLAN_PUBLISHED_IMMUTABLE_FIELDS" },
    });
    await expect(
      admin.change(undefined, {
        action: "updatePlan",
        id: plan.id,
        kind: "base",
      }),
    ).rejects.toMatchObject({
      response: { code: "PLAN_PUBLISHED_IMMUTABLE_FIELDS" },
    });
    await admin.change(undefined, {
      action: "updatePlan",
      id: plan.id,
      visibility: "archived",
      sortOrder: 4,
      productScope: ["replacement", product.code],
    });
    expect(await db.plan.findUnique({ where: { id: plan.id } })).toMatchObject({
      visibility: "archived",
      sortOrder: 4,
      productScope: [product.code, "replacement"],
    });

    const account = await db.billingAccount.create({
      data: { ownerIdentityId: identity.id, personalOwnerId: identity.id },
    });
    const rate = await db.creditRateVersion.create({
      data: {
        productId: product.id,
        version: 1,
        creditValueMicros: 1000n,
        effectiveFrom: when,
        publishedAt: when,
      },
    });
    const event = {
      accountId: account.id,
      productId: product.id,
      featureId: randomUUID(),
      provider: "openrouter",
      model: "test-model",
      status: "ok" as const,
      costSource: "catalog",
      costNanos: 200_000n,
      creditsChargedMilli: 500n,
      creditRateVersionId: rate.id,
      occurredAt: when,
    };
    const first = await db.usageEvent.create({
      data: { ...event, idempotencyKey: "first" },
    });
    const second = await db.usageEvent.create({
      data: { ...event, idempotencyKey: "second", creditRateVersionId: null },
    });
    await db.usageEvent.create({
      data: { ...event, idempotencyKey: "different-model", model: "other" },
    });
    const newer = [first.id, second.id].sort().at(-1);
    const from = new Date(when.getTime() - 1000).toISOString();
    const to = new Date(when.getTime() + 1000).toISOString();
    const getPage = (before?: string, beforeId?: string) =>
      admin.usage(
        undefined,
        product.id,
        account.id,
        undefined,
        event.provider,
        event.status,
        "1",
        before,
        beforeId,
        event.model,
        from,
        to,
      );
    const expectedEvents = [
      { id: first.id, valueNanos: "500000", marginNanos: "300000" },
      { id: second.id, valueNanos: null, marginNanos: null },
    ].sort((a, b) => b.id.localeCompare(a.id));
    await expect(getPage()).resolves.toEqual([
      expect.objectContaining(expectedEvents[0]),
    ]);
    await expect(getPage(when.toISOString(), newer)).resolves.toEqual([
      expect.objectContaining(expectedEvents[1]),
    ]);
    await expect(
      admin.usageTrend(undefined, { productId: product.id, days: "2" }),
    ).resolves.toEqual([
      expect.objectContaining({ requests: "3", costNanos: "600000" }),
    ]);
    await expect(
      admin.margin(undefined, product.id, undefined, undefined, "account"),
    ).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          accountId: account.id,
          valueNanos: "1000000",
          marginNanos: "600000",
        }),
      ]),
    );
  } finally {
    await db.$disconnect();
    await postgres.stop();
  }
}, 120000);
