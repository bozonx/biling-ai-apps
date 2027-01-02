import { CatalogService } from "../../apps/api/src/catalog.js";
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

test("account erasure protects provider follow-up and archived plans stay out of the catalog", async () => {
  const postgres = await new PostgreSqlContainer("postgres:18-alpine").start();
  const connectionString = postgres.getConnectionUri();
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  try {
    execFileSync("pnpm", ["db:deploy"], {
      env: { ...process.env, DATABASE_URL: connectionString },
      stdio: "pipe",
    });
    const actor = await db.identity.create({ data: {} });
    const identity = await db.identity.create({
      data: { displayName: "Test owner" },
    });
    const account = await db.billingAccount.create({
      data: {
        ownerIdentityId: identity.id,
        personalOwnerId: identity.id,
        email: "test@example.com",
        emailVerifiedAt: new Date(),
      },
    });
    const product = await db.product.create({
      data: { code: "erasure", name: "Erasure" },
    });
    await db.accountCustomer.create({
      data: {
        source: "paddle",
        accountId: account.id,
        externalCustomerId: "customer_ref",
      },
    });
    const pack = await db.creditPack.create({
      data: { productId: product.id, code: "test-pack", creditsMilli: 1000n },
    });
    const offer = await db.creditPackOffer.create({
      data: {
        creditPackId: pack.id,
        source: "paddle",
        amountMicros: 10_000n,
        currency: "USD",
      },
    });
    const checkout = await db.checkoutSession.create({
      data: {
        accountId: account.id,
        productId: product.id,
        source: "paddle",
        creditPackOfferId: offer.id,
        idempotencyKey: "checkout",
        expiresAt: new Date(Date.now() + 60_000),
        returnUrl: "https://example.com/",
      },
    });
    const admin = new AdminController(
      db as Database,
      {} as WalletService,
      { authorize: async () => actor.id } as unknown as StaffAccess,
    );
    const plan = await db.plan.create({
      data: {
        code: "archivable",
        name: "Archivable",
        kind: "base",
        productScope: [product.code],
        visibility: "unlisted",
      },
    });
    const feature = await db.productFeature.create({
      data: { productId: product.id, key: "tracked", pricing: "fixed" },
    });
    const effectiveFrom = new Date(Date.now() - 1000);
    await db.planVersion.create({
      data: {
        planId: plan.id,
        version: 1,
        effectiveFrom,
        publishedAt: effectiveFrom,
        limits: {
          [product.code]: [
            {
              scope: "account",
              window: "day",
              meter: "requests",
              max: "10",
              feature: feature.key,
            },
          ],
        },
      },
    });
    await admin.change(undefined, {
      action: "updateProduct",
      id: product.id,
      settings: { defaultPlanId: plan.id },
    });
    await expect(
      admin.change(undefined, {
        action: "delete",
        target: "feature",
        id: feature.id,
      }),
    ).rejects.toMatchObject({ response: { code: "CATALOG_ENTITY_IN_USE" } });
    const catalog = new CatalogService(db as Database);
    await expect(
      catalog.getMeCatalog(account.id, product.id),
    ).resolves.toMatchObject({ defaultPlanCode: plan.code });
    await expect(
      admin.change(undefined, {
        action: "updatePlan",
        id: plan.id,
        visibility: "archived",
      }),
    ).rejects.toMatchObject({ response: { code: "PLAN_IS_DEFAULT" } });
    // Cover a legacy product that still points to an archived plan.
    await db.plan.update({
      where: { id: plan.id },
      data: { visibility: "archived" },
    });
    await expect(
      catalog.getMeCatalog(account.id, product.id),
    ).resolves.toMatchObject({ defaultPlanCode: null, plans: [] });
    await expect(
      admin.createPlanGrant(undefined, account.id, {
        productId: product.id,
        source: "default",
        planId: plan.id,
      }),
    ).rejects.toMatchObject({ response: { code: "PLAN_ARCHIVED" } });
    await expect(
      admin.deleteAccount(undefined, account.id),
    ).resolves.toMatchObject({
      status: "deleted",
      email: null,
      emailVerifiedAt: null,
    });
    await admin.deleteAccount(undefined, account.id);
    const tasks = await db.adminTask.findMany({
      where: { accountId: account.id },
    });
    expect(tasks).toHaveLength(1);
    expect(tasks[0]?.details).toMatchObject({
      customers: [{ source: "paddle", externalCustomerId: "customer_ref" }],
    });
    await expect(
      db.accountCustomer.findFirst({ where: { accountId: account.id } }),
    ).resolves.toMatchObject({ externalCustomerId: null });
    await expect(
      db.checkoutSession.findUnique({ where: { id: checkout.id } }),
    ).resolves.toMatchObject({ returnUrl: null, status: "expired" });
    await expect(
      admin.createEntitlementOverride(undefined, account.id, {
        productId: product.id,
        key: "test.key",
        value: true,
        reason: "Test override",
      }),
    ).rejects.toMatchObject({ response: { code: "ACCOUNT_DELETED" } });
    await admin.change(undefined, { action: "resolveTask", id: tasks[0]!.id });
    await expect(
      db.adminTask.findUnique({ where: { id: tasks[0]!.id } }),
    ).resolves.toMatchObject({ status: "resolved", details: {} });
  } finally {
    await db.$disconnect();
    await postgres.stop();
  }
}, 120000);
