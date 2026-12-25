import type { Prisma } from "./generated/prisma/client.js";
import { tiersSchema } from "./metering.js";
import { WalletService } from "./wallet.js";
import {
  Body,
  Controller,
  Get,
  Post,
  Param,
  Query,
  Headers,
  Inject,
  BadRequestException,
  ConflictException,
  NotFoundException,
} from "@nestjs/common";
import { z } from "zod";
import { createHash, randomBytes } from "node:crypto";
import { Database } from "./database.js";
import { StaffAccess } from "./staff.js";
import { json } from "./json.js";
import {
  buildAuditAfterSummary,
  enrichAuditLogs,
  inferAuditTargetType,
} from "./admin-audit-helpers.js";
const id = z.uuid();
const name = z.string().min(1).max(120);
const amount = z
  .string()
  .regex(/^[1-9][0-9]{0,18}$/)
  .refine((v) => BigInt(v) <= 9223372036854775807n);
const limitRule = z.object({
  scope: z.enum(["account", "actor"]),
  window: z.enum(["minute", "hour", "day", "month"]),
  meter: z.enum(["requests", "credits", "cost_nanos"]),
  max: z.string().regex(/^(0|[1-9][0-9]{0,18})$/),
  feature: name.optional(),
});
const actionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("route"),
    provider: name,
    model: name,
    variant: name,
    kind: z.enum(["llm", "stt", "tts", "image", "video", "mt", "embed"]),
  }),
  z.object({
    action: z.literal("productRoute"),
    productId: id,
    routeId: id,
    isActive: z.boolean().optional(),
    requires: z.record(z.string(), z.unknown()).optional(),
  }),
  z.object({
    action: z.literal("markup"),
    productId: id,
    version: z.number().int().positive(),
    tiers: tiersSchema,
    minChargeMilli: z.string().regex(/^(0|[1-9][0-9]{0,18})$/),
    effectiveFrom: z.iso.datetime(),
  }),
  z.object({
    action: z.literal("limitPolicy"),
    productId: id,
    window: limitRule.shape.window,
    meter: limitRule.shape.meter,
    max: limitRule.shape.max,
  }),
  z.object({
    action: z.literal("updateLimitPolicy"),
    id,
    window: limitRule.shape.window.optional(),
    meter: limitRule.shape.meter.optional(),
    max: limitRule.shape.max.optional(),
    isActive: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("entitlementKey"),
    productId: id,
    key: name,
    type: z.enum(["bool", "int", "enum"]),
    merge: z.enum(["max", "or"]),
    enumValues: z.array(name).default([]),
    keepOnReadOnly: z.boolean().default(false),
    description: z.string().max(500).optional(),
  }),
  z.object({
    action: z.literal("updateEntitlementKey"),
    id,
    enumValues: z.array(name).optional(),
    keepOnReadOnly: z.boolean().optional(),
    description: z.string().max(500).optional(),
  }),
  z.object({
    action: z.literal("resolveTask"),
    id,
    status: z.enum(["resolved", "dismissed"]).optional(),
  }),

  z.object({
    action: z.literal("endVersion"),
    id,
    effectiveTo: z.iso.datetime(),
  }),

  z.object({
    action: z.literal("publish"),
    target: z.enum(["version", "rate", "routePrice", "markup", "price"]),
    id,
    effectiveFrom: z.iso.datetime(),
  }),
  z.object({ action: z.literal("revokeVersion"), id }),

  z.object({
    action: z.literal("routePrice"),
    routeId: id,
    version: z.number().int().positive(),
    effectiveFrom: z.iso.datetime(),
    items: z
      .array(
        z.object({
          meter: name,
          unitNanos: z.string().regex(/^(0|[1-9][0-9]{0,18})$/),
          per: amount,
          minBillableUnits: amount.optional(),
          tier: z
            .object({ fromContextTokens: z.number().int().nonnegative() })
            .optional(),
        }),
      )
      .min(1),
  }),
  z.object({
    action: z.literal("price"),
    featureId: id,
    version: z.number().int().positive(),
    creditsMilli: amount,
    unit: name,
    per: amount,
  }),
  z.object({
    action: z.literal("product"),
    code: z.string().regex(/^[a-z][a-z0-9_-]{1,63}$/),
    name,
  }),
  z.object({
    action: z.literal("feature"),
    productId: id,
    key: name,
    pricing: z.enum(["fixed", "metered"]),
    requires: z.record(z.string(), z.unknown()).optional(),
    defaultRouteId: id.nullable().optional(),
    defaultHoldTtlSec: z.number().int().min(1).optional(),
    display: z.record(z.string(), z.unknown()).optional(),
  }),
  z.object({
    action: z.literal("creditPack"),
    productId: id,
    code: name,
    creditsMilli: amount,
    validityDays: z.number().int().min(1).default(365),
    visibility: z.enum(["public", "unlisted", "archived"]).default("public"),
    display: z.record(z.string(), z.unknown()).optional(),
  }),
  z.object({
    action: z.literal("quotaKey"),
    productId: id,
    key: name,
    unit: name,
    overPolicy: z.record(z.string(), z.unknown()).default({ mode: "deny" }),
  }),
  z.object({
    action: z.literal("webhookEndpoint"),
    productId: id,
    url: z.string().url().max(500),
    events: z.array(name).min(1),
  }),
  z.object({
    action: z.literal("rate"),
    productId: id,
    version: z.number().int().positive(),
    creditValueMicros: amount,
  }),
  z.object({
    action: z.literal("plan"),
    code: name,
    name,
    productScope: z.array(name).min(1),
    kind: z.enum(["base", "addon"]),
  }),
  z.object({
    action: z.literal("version"),
    planId: id,
    version: z.number().int().positive(),
    creditGrants: z.record(z.string(), amount),
    limits: z.record(z.string(), z.array(limitRule)).default({}),
    entitlements: z.record(
      z.string(),
      z.record(z.string(), z.union([z.boolean(), z.number(), z.string()])),
    ),
    creditGrantInterval: z.enum(["day", "week", "month", "year"]),
    creditGrantIntervalCount: z.number().int().min(1).max(120),
  }),
  z.object({
    action: z.literal("key"),
    productId: id,
    name,
    scopes: z
      .array(
        z.enum([
          "wallets:read",
          "entitlements:read",
          "usage:read",
          "holds:write",
          "credits:grant",
        ]),
      )
      .min(1),
  }),
  z.object({ action: z.literal("revokeKey"), id }),
  z.object({
    action: z.literal("updateProduct"),
    id,
    name: name.optional(),
    status: z.enum(["active", "disabled"]).optional(),
    lateCommitWindowSec: z.number().int().min(0).optional(),
    settings: z.record(z.string(), z.unknown()).optional(),
    display: z.record(z.string(), z.unknown()).optional(),
  }),
  z.object({
    action: z.literal("updatePlan"),
    id,
    name: name.optional(),
    kind: z.enum(["base", "addon"]).optional(),
    productScope: z.array(name).min(1).optional(),
  }),
  z.object({
    action: z.literal("updateFeature"),
    id,
    pricing: z.enum(["fixed", "metered"]).optional(),
    status: z.enum(["active", "disabled"]).optional(),
    requires: z.record(z.string(), z.unknown()).optional(),
    defaultRouteId: id.nullable().optional(),
    defaultHoldTtlSec: z.number().int().min(1).optional(),
    display: z.record(z.string(), z.unknown()).optional(),
  }),
  z.object({
    action: z.literal("updateCreditPack"),
    id,
    creditsMilli: amount.optional(),
    validityDays: z.number().int().min(1).optional(),
    visibility: z.enum(["public", "unlisted", "archived"]).optional(),
    display: z.record(z.string(), z.unknown()).optional(),
  }),
  z.object({
    action: z.literal("updateQuotaKey"),
    id,
    unit: name.optional(),
    overPolicy: z.record(z.string(), z.unknown()).optional(),
  }),
  z.object({
    action: z.literal("updateWebhookEndpoint"),
    id,
    url: z.string().url().max(500).optional(),
    events: z.array(name).min(1).optional(),
    status: z.enum(["active", "disabled"]).optional(),
  }),
  z.object({
    action: z.literal("updateRoute"),
    id,
    provider: name.optional(),
    model: name.optional(),
    variant: name.optional(),
    kind: z
      .enum(["llm", "stt", "tts", "image", "video", "mt", "embed"])
      .optional(),
  }),
  z.object({
    action: z.literal("updateProductRoute"),
    productId: id,
    routeId: id,
    isActive: z.boolean().optional(),
    requires: z.record(z.string(), z.unknown()).optional(),
  }),
  z.object({
    action: z.literal("updateKey"),
    id,
    name: name.optional(),
    scopes: z
      .array(
        z.enum([
          "wallets:read",
          "entitlements:read",
          "usage:read",
          "holds:write",
          "credits:grant",
        ]),
      )
      .min(1)
      .optional(),
  }),
  z.object({
    action: z.literal("updatePrice"),
    id,
    creditsMilli: amount.optional(),
    unit: name.optional(),
    per: amount.optional(),
  }),
  z.object({
    action: z.literal("updateRate"),
    id,
    creditValueMicros: amount,
  }),
  z.object({
    action: z.literal("delete"),
    target: z.enum([
      "product",
      "plan",
      "feature",
      "route",
      "productRoute",
      "key",
      "price",
      "rate",
      "markup",
      "routePrice",
      "version",
      "limitPolicy",
      "entitlementKey",
      "creditPack",
      "quotaKey",
      "webhookEndpoint",
    ]),
    id: id.optional(),
    productId: id.optional(),
    routeId: id.optional(),
  }),
]);
@Controller("admin")
export class AdminController {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(WalletService) private readonly wallets: WalletService,
    @Inject(StaffAccess) private readonly staff: StaffAccess,
  ) {}
  @Post("credits")
  async grant(
    @Headers("authorization") auth: string | undefined,
    @Headers("idempotency-key") key: string | undefined,
    @Body() body: unknown,
  ) {
    const actor = await this.staff.authorize(auth, true);
    const input = z
      .object({
        productId: id,
        accountId: id,
        amountMilli: amount,
        creditRateVersionId: id,
      })
      .safeParse(body);
    if (!input.success || !key || key.length > 200)
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    return json(
      await this.wallets.grant(input.data.productId, key, input.data, actor),
    );
  }
  @Get("margin")
  async margin(@Headers("authorization") auth?: string) {
    await this.staff.authorize(auth);
    const rows = await this.db.usageEvent.groupBy({
      by: ["productId", "routeId", "provider", "model", "creditRateVersionId"],
      _sum: { creditsChargedMilli: true, costNanos: true },
      _count: true,
    });
    const rates = await this.db.creditRateVersion.findMany({
      where: {
        id: {
          in: rows.flatMap((row) =>
            row.creditRateVersionId ? [row.creditRateVersionId] : [],
          ),
        },
      },
    });
    return json(
      rows.map((row) => {
        const rate = rates.find((rate) => rate.id === row.creditRateVersionId);
        const valueNanos = rate
          ? (row._sum.creditsChargedMilli ?? 0n) * rate.creditValueMicros
          : null;
        return {
          ...row,
          valueNanos,
          marginNanos:
            valueNanos === null
              ? null
              : valueNanos - (row._sum.costNanos ?? 0n),
        };
      }),
    );
  }

  @Get("accounts")
  async accounts(
    @Headers("authorization") auth?: string,
    @Query("q") q?: string,
  ) {
    await this.staff.authorize(auth);
    const search = q?.trim();
    const isUuid = search ? id.safeParse(search).success : false;
    const rows = await this.db.billingAccount.findMany({
      take: 100,
      orderBy: { createdAt: "desc" },
      where: search
        ? {
            OR: [
              ...(isUuid ? [{ id: search }] : []),
              { email: { contains: search, mode: "insensitive" } },
              { externalRef: { contains: search, mode: "insensitive" } },
            ],
          }
        : undefined,
      include: {
        wallets: {
          select: {
            productId: true,
            balanceMilli: true,
            heldMilli: true,
            debtMilli: true,
            updatedAt: true,
          },
        },
      },
    });
    return json(rows);
  }

  @Get("accounts/:id")
  async accountDetail(
    @Headers("authorization") auth: string | undefined,
    @Param("id") accountId: string,
  ) {
    await this.staff.authorize(auth);
    if (!id.safeParse(accountId).success) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    const account = await this.db.billingAccount.findUnique({
      where: { id: accountId },
      include: {
        wallets: true,
        buckets: { take: 50, orderBy: { createdAt: "desc" } },
        operations: { take: 50, orderBy: { createdAt: "desc" } },
        planGrants: { take: 50, orderBy: { createdAt: "desc" } },
      },
    });
    if (!account) {
      throw new NotFoundException({ code: "ACCOUNT_NOT_FOUND" });
    }
    return json(account);
  }

  @Get("audit")
  async audit(@Headers("authorization") auth?: string) {
    await this.staff.authorize(auth);
    const rows = await this.db.adminAuditLog.findMany({
      take: 200,
      orderBy: { createdAt: "desc" },
    });
    return json(await enrichAuditLogs(this.db, rows));
  }

  @Get("staff")
  async staffList(
    @Headers("authorization") auth?: string,
    @Query("q") q?: string,
  ) {
    await this.staff.authorize(auth);
    const search = q?.trim() || "";
    const isUuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        search,
      );
    const where: Prisma.IdentityWhereInput = {
      deletedAt: null,
      staffRoles: { some: {} },
      ...(search
        ? {
            OR: [
              ...(isUuid ? [{ id: search }] : []),
              { displayName: { contains: search, mode: "insensitive" } },
              {
                bindings: {
                  some: {
                    subject: { contains: search, mode: "insensitive" },
                  },
                },
              },
            ],
          }
        : {}),
    };
    const rows = await this.db.identity.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: 100,
      include: {
        staffRoles: { orderBy: { createdAt: "asc" } },
        bindings: {
          where: { deletedAt: null },
          select: { id: true, issuer: true, subject: true, createdAt: true },
        },
        _count: { select: { auditLogs: true } },
      },
    });
    return json(rows);
  }

  @Get("staff/:id")
  async staffDetail(
    @Headers("authorization") auth: string | undefined,
    @Param("id") staffId: string,
  ) {
    await this.staff.authorize(auth);
    const parsedId = id.safeParse(staffId);
    if (!parsedId.success) {
      throw new BadRequestException({ code: "INVALID_STAFF_ID" });
    }
    const member = await this.db.identity.findFirst({
      where: { id: parsedId.data, deletedAt: null },
      include: {
        staffRoles: { orderBy: { createdAt: "asc" } },
        bindings: {
          where: { deletedAt: null },
          select: { id: true, issuer: true, subject: true, createdAt: true },
        },
        auditLogs: {
          orderBy: { createdAt: "desc" },
          take: 50,
        },
      },
    });
    if (!member) {
      throw new NotFoundException({ code: "STAFF_NOT_FOUND" });
    }
    const enrichedLogs = await enrichAuditLogs(this.db, member.auditLogs);
    return json({ ...member, auditLogs: enrichedLogs });
  }

  @Post("staff/:id")
  async updateStaff(
    @Headers("authorization") auth: string | undefined,
    @Param("id") staffId: string,
    @Body() body: unknown,
  ) {
    const actorIdentityId = await this.staff.authorize(auth);
    const parsedId = id.safeParse(staffId);
    if (!parsedId.success) {
      throw new BadRequestException({ code: "INVALID_STAFF_ID" });
    }
    const schema = z
      .object({
        displayName: z.string().trim().max(120).nullable().optional(),
        roles: z
          .array(z.enum(["owner", "admin", "support", "viewer"]))
          .min(1)
          .optional(),
      })
      .strict();
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ code: "INVALID_INPUT" });
    }
    const targetId = parsedId.data;
    const input = parsed.data;
    return json(
      await this.db.$transaction(async (tx) => {
        const existing = await tx.identity.findFirst({
          where: { id: targetId, deletedAt: null },
          include: { staffRoles: true },
        });
        if (!existing) {
          throw new NotFoundException({ code: "STAFF_NOT_FOUND" });
        }
        if (input.displayName !== undefined) {
          await tx.identity.update({
            where: { id: targetId },
            data: { displayName: input.displayName || null },
          });
        }
        if (input.roles !== undefined) {
          const uniqueRoles = [...new Set(input.roles)];
          await tx.staffRole.deleteMany({ where: { identityId: targetId } });
          await tx.staffRole.createMany({
            data: uniqueRoles.map((role) => ({ identityId: targetId, role })),
          });
        }
        const updated = await tx.identity.findUniqueOrThrow({
          where: { id: targetId },
          include: {
            staffRoles: { orderBy: { createdAt: "asc" } },
            bindings: {
              where: { deletedAt: null },
              select: {
                id: true,
                issuer: true,
                subject: true,
                createdAt: true,
              },
            },
          },
        });
        await tx.adminAuditLog.create({
          data: {
            actorIdentityId,
            action: "updateStaff",
            targetType: "staff",
            targetId,
            after: {
              displayName: updated.displayName,
              roles: updated.staffRoles.map((r) => r.role),
            },
          },
        });
        return updated;
      }),
    );
  }

  @Get("usage")
  async usage(@Headers("authorization") auth?: string) {
    await this.staff.authorize(auth);
    const rows = await this.db.usageEvent.findMany({
      take: 100,
      orderBy: { occurredAt: "desc" },
    });
    return json(rows);
  }

  @Get("catalog")
  async catalog(@Headers("authorization") auth?: string) {
    await this.staff.authorize(auth);
    const [
      products,
      features,
      prices,
      rates,
      plans,
      versions,
      keys,
      routes,
      routePrices,
      markups,
      productRoutes,
      tasks,
      limitPolicies,
      entitlementKeys,
      quotaKeys,
      creditPacks,
      webhookEndpoints,
    ] = await Promise.all([
      this.db.product.findMany({ take: 500, orderBy: { createdAt: "desc" } }),
      this.db.productFeature.findMany({ take: 500 }),
      this.db.featurePrice.findMany({ take: 500 }),
      this.db.creditRateVersion.findMany({ take: 500 }),
      this.db.plan.findMany({ take: 500 }),
      this.db.planVersion.findMany({ take: 500 }),
      this.db.productApiKey.findMany({
        take: 500,
        select: {
          id: true,
          productId: true,
          name: true,
          prefix: true,
          scopes: true,
          status: true,
        },
      }),
      this.db.modelRoute.findMany({ take: 100 }),
      this.db.routePriceVersion.findMany({
        take: 100,
        include: { items: true },
      }),
      this.db.markupPolicyVersion.findMany({ take: 100 }),
      this.db.productModelRoute.findMany({ take: 100 }),
      this.db.adminTask.findMany({ take: 100, orderBy: { createdAt: "desc" } }),
      this.db.limitPolicy.findMany({
        take: 100,
        orderBy: { createdAt: "desc" },
      }),
      this.db.productEntitlementKey.findMany({
        take: 200,
        orderBy: { key: "asc" },
      }),
      this.db.productQuotaKey.findMany({
        take: 200,
        orderBy: { key: "asc" },
      }),
      this.db.creditPack.findMany({
        take: 200,
        orderBy: { code: "asc" },
      }),
      this.db.productWebhookEndpoint.findMany({
        take: 200,
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          productId: true,
          url: true,
          events: true,
          status: true,
          createdAt: true,
          updatedAt: true,
        },
      }),
    ]);
    return json({
      products,
      features,
      prices,
      rates,
      plans,
      versions,
      keys,
      routes,
      routePrices,
      markups,
      productRoutes,
      tasks,
      limitPolicies,
      entitlementKeys,
      quotaKeys,
      creditPacks,
      webhookEndpoints,
    });
  }
  @Post("catalog")
  async change(
    @Headers("authorization") auth: string | undefined,
    @Body() body: unknown,
  ) {
    const actorIdentityId = await this.staff.authorize(auth, true);
    const parsed = actionSchema.safeParse(body);
    if (!parsed.success)
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    const input = parsed.data;
    return this.db.$transaction(async (tx) => {
      const now = new Date();
      let result: { id: string };
      let secret: string | undefined;
      switch (input.action) {
        case "route":
          result = await tx.modelRoute.create({
            data: {
              provider: input.provider,
              model: input.model,
              variant: input.variant,
              kind: input.kind,
            },
          });
          break;
        case "productRoute":
          await tx.productModelRoute.upsert({
            where: {
              productId_routeId: {
                productId: input.productId,
                routeId: input.routeId,
              },
            },
            update: {
              isActive: input.isActive ?? true,
              ...(input.requires !== undefined
                ? { requires: input.requires as Prisma.InputJsonValue }
                : {}),
            },
            create: {
              productId: input.productId,
              routeId: input.routeId,
              isActive: input.isActive ?? true,
              ...(input.requires !== undefined
                ? { requires: input.requires as Prisma.InputJsonValue }
                : {}),
            },
          });
          result = { id: input.routeId };
          break;
        case "markup":
          result = await tx.markupPolicyVersion.create({
            data: {
              productId: input.productId,
              version: input.version,
              tiers: input.tiers,
              minChargeMilli: BigInt(input.minChargeMilli),
              effectiveFrom: new Date(input.effectiveFrom),
            },
          });
          break;
        case "limitPolicy":
          result = await tx.limitPolicy.create({
            data: {
              productId: input.productId,
              scope: "product",
              window: input.window,
              meter: input.meter,
              max: BigInt(input.max),
            },
          });
          break;
        case "updateLimitPolicy":
          result = await tx.limitPolicy.update({
            where: { id: input.id },
            data: {
              ...(input.window ? { window: input.window } : {}),
              ...(input.meter ? { meter: input.meter } : {}),
              ...(input.max !== undefined ? { max: BigInt(input.max) } : {}),
              ...(input.isActive !== undefined
                ? { isActive: input.isActive }
                : {}),
            },
          });
          break;
        case "entitlementKey":
          result = await tx.productEntitlementKey.create({
            data: {
              productId: input.productId,
              key: input.key,
              type: input.type,
              merge: input.merge,
              enumValues: input.enumValues,
              keepOnReadOnly: input.keepOnReadOnly,
              description: input.description,
            },
          });
          break;
        case "updateEntitlementKey":
          result = await tx.productEntitlementKey.update({
            where: { id: input.id },
            data: {
              ...(input.enumValues !== undefined
                ? { enumValues: input.enumValues }
                : {}),
              ...(input.keepOnReadOnly !== undefined
                ? { keepOnReadOnly: input.keepOnReadOnly }
                : {}),
              ...(input.description !== undefined
                ? { description: input.description }
                : {}),
            },
          });
          break;
        case "resolveTask":
          result = await tx.adminTask.update({
            where: { id: input.id },
            data: {
              status: input.status ?? "resolved",
              resolvedAt: now,
            },
          });
          break;
        case "endVersion":
          result = await tx.planVersion.update({
            where: { id: input.id },
            data: { effectiveTo: new Date(input.effectiveTo) },
          });
          break;
        case "publish": {
          const args = {
            where: { id: input.id, publishedAt: null },
            data: {
              publishedAt: now,
              effectiveFrom: new Date(input.effectiveFrom),
            },
          };
          if (args.data.effectiveFrom < now)
            throw new BadRequestException({ code: "INVALID_EFFECTIVE_FROM" });
          const rows =
            input.target === "version"
              ? await tx.planVersion.updateMany(args)
              : input.target === "rate"
                ? await tx.creditRateVersion.updateMany(args)
                : input.target === "markup"
                  ? await tx.markupPolicyVersion.updateMany(args)
                  : input.target === "price"
                    ? await tx.featurePrice.updateMany(args)
                    : await tx.routePriceVersion.updateMany(args);
          if (rows.count !== 1)
            throw new ConflictException({ code: "VERSION_NOT_DRAFT" });
          result = { id: input.id };
          break;
        }
        case "revokeVersion":
          result = await tx.planVersion.update({
            where: { id: input.id },
            data: { revokedAt: now },
          });
          break;
        case "routePrice":
          result = await tx.routePriceVersion.create({
            data: {
              routeId: input.routeId,
              version: input.version,
              effectiveFrom: new Date(input.effectiveFrom),
              source: "manual",
              approvedBy: actorIdentityId,
              items: {
                create: input.items.map((item) => ({
                  ...item,
                  minBillableUnits:
                    item.minBillableUnits === undefined
                      ? undefined
                      : BigInt(item.minBillableUnits),
                  unitNanos: BigInt(item.unitNanos),
                  per: BigInt(item.per),
                })),
              },
            },
          });
          break;
        case "price": {
          const targetFeature = await tx.productFeature.findUnique({
            where: { id: input.featureId },
            select: { id: true, pricing: true },
          });
          if (!targetFeature) {
            throw new BadRequestException({ code: "FEATURE_NOT_FOUND" });
          }
          if (targetFeature.pricing !== "fixed") {
            throw new BadRequestException({ code: "FEATURE_NOT_FIXED" });
          }
          result = await tx.featurePrice.create({
            data: {
              featureId: input.featureId,
              version: input.version,
              creditsMilli: BigInt(input.creditsMilli),
              unit: input.unit,
              per: BigInt(input.per),
              effectiveFrom: now,
            },
          });
          break;
        }
        case "product":
          result = await tx.product.create({
            data: { code: input.code, name: input.name },
          });
          break;
        case "feature":
          result = await tx.productFeature.create({
            data: {
              productId: input.productId,
              key: input.key,
              pricing: input.pricing,
              ...(input.requires !== undefined
                ? { requires: input.requires as Prisma.InputJsonValue }
                : {}),
              ...(input.defaultRouteId !== undefined
                ? { defaultRouteId: input.defaultRouteId }
                : {}),
              ...(input.defaultHoldTtlSec !== undefined
                ? { defaultHoldTtlSec: input.defaultHoldTtlSec }
                : {}),
              ...(input.display !== undefined
                ? { display: input.display as Prisma.InputJsonValue }
                : {}),
            },
          });
          break;
        case "creditPack":
          result = await tx.creditPack.create({
            data: {
              productId: input.productId,
              code: input.code,
              creditsMilli: BigInt(input.creditsMilli),
              validityDays: input.validityDays,
              visibility: input.visibility,
              ...(input.display !== undefined
                ? { display: input.display as Prisma.InputJsonValue }
                : {}),
            },
          });
          break;
        case "quotaKey":
          result = await tx.productQuotaKey.create({
            data: {
              productId: input.productId,
              key: input.key,
              unit: input.unit,
              overPolicy: input.overPolicy as Prisma.InputJsonValue,
            },
          });
          break;
        case "webhookEndpoint": {
          secret = `whsec_${randomBytes(24).toString("base64url")}`;
          result = await tx.productWebhookEndpoint.create({
            data: {
              productId: input.productId,
              url: input.url,
              events: input.events,
              secretEncrypted: secret,
            },
          });
          break;
        }
        case "rate":
          result = await tx.creditRateVersion.create({
            data: {
              productId: input.productId,
              version: input.version,
              creditValueMicros: BigInt(input.creditValueMicros),
              effectiveFrom: now,
            },
          });
          break;
        case "plan":
          result = await tx.plan.create({
            data: {
              code: input.code,
              name: input.name,
              productScope: input.productScope,
              kind: input.kind,
            },
          });
          break;
        case "version": {
          const { action: _, ...data } = input;
          void _;
          result = await tx.planVersion.create({
            data: { ...data, effectiveFrom: now },
          });
          break;
        }
        case "key": {
          secret = `bill_${randomBytes(32).toString("base64url")}`;
          result = await tx.productApiKey.create({
            data: {
              productId: input.productId,
              name: input.name,
              scopes: input.scopes,
              prefix: secret.slice(0, 12),
              keyHash: createHash("sha256").update(secret).digest("hex"),
            },
          });
          break;
        }
        case "revokeKey":
          result = await tx.productApiKey.update({
            where: { id: input.id },
            data: { status: "revoked", revokedAt: now },
          });
          break;
        case "updateProduct":
          result = await tx.product.update({
            where: { id: input.id },
            data: {
              ...(input.name ? { name: input.name } : {}),
              ...(input.status ? { status: input.status } : {}),
              ...(input.lateCommitWindowSec !== undefined
                ? { lateCommitWindowSec: input.lateCommitWindowSec }
                : {}),
              ...(input.settings !== undefined
                ? { settings: input.settings as Prisma.InputJsonValue }
                : {}),
              ...(input.display !== undefined
                ? { display: input.display as Prisma.InputJsonValue }
                : {}),
            },
          });
          break;
        case "updatePlan":
          result = await tx.plan.update({
            where: { id: input.id },
            data: {
              ...(input.name ? { name: input.name } : {}),
              ...(input.kind ? { kind: input.kind } : {}),
              ...(input.productScope
                ? { productScope: input.productScope }
                : {}),
            },
          });
          break;
        case "updateFeature":
          result = await tx.productFeature.update({
            where: { id: input.id },
            data: {
              ...(input.pricing ? { pricing: input.pricing } : {}),
              ...(input.status ? { status: input.status } : {}),
              ...(input.requires !== undefined
                ? { requires: input.requires as Prisma.InputJsonValue }
                : {}),
              ...(input.defaultRouteId !== undefined
                ? { defaultRouteId: input.defaultRouteId }
                : {}),
              ...(input.defaultHoldTtlSec !== undefined
                ? { defaultHoldTtlSec: input.defaultHoldTtlSec }
                : {}),
              ...(input.display !== undefined
                ? { display: input.display as Prisma.InputJsonValue }
                : {}),
            },
          });
          break;
        case "updateCreditPack":
          result = await tx.creditPack.update({
            where: { id: input.id },
            data: {
              ...(input.creditsMilli !== undefined
                ? { creditsMilli: BigInt(input.creditsMilli) }
                : {}),
              ...(input.validityDays !== undefined
                ? { validityDays: input.validityDays }
                : {}),
              ...(input.visibility !== undefined
                ? { visibility: input.visibility }
                : {}),
              ...(input.display !== undefined
                ? { display: input.display as Prisma.InputJsonValue }
                : {}),
            },
          });
          break;
        case "updateQuotaKey":
          result = await tx.productQuotaKey.update({
            where: { id: input.id },
            data: {
              ...(input.unit !== undefined ? { unit: input.unit } : {}),
              ...(input.overPolicy !== undefined
                ? { overPolicy: input.overPolicy as Prisma.InputJsonValue }
                : {}),
            },
          });
          break;
        case "updateWebhookEndpoint":
          result = await tx.productWebhookEndpoint.update({
            where: { id: input.id },
            data: {
              ...(input.url !== undefined ? { url: input.url } : {}),
              ...(input.events !== undefined ? { events: input.events } : {}),
              ...(input.status !== undefined ? { status: input.status } : {}),
            },
          });
          break;
        case "updateRoute":
          result = await tx.modelRoute.update({
            where: { id: input.id },
            data: {
              ...(input.provider ? { provider: input.provider } : {}),
              ...(input.model ? { model: input.model } : {}),
              ...(input.variant ? { variant: input.variant } : {}),
              ...(input.kind ? { kind: input.kind } : {}),
            },
          });
          break;
        case "updateProductRoute":
          await tx.productModelRoute.update({
            where: {
              productId_routeId: {
                productId: input.productId,
                routeId: input.routeId,
              },
            },
            data: {
              ...(input.isActive !== undefined
                ? { isActive: input.isActive }
                : {}),
              ...(input.requires !== undefined
                ? { requires: input.requires as Prisma.InputJsonValue }
                : {}),
            },
          });
          result = { id: `${input.productId}_${input.routeId}` };
          break;
        case "updateKey":
          result = await tx.productApiKey.update({
            where: { id: input.id },
            data: {
              ...(input.name ? { name: input.name } : {}),
              ...(input.scopes ? { scopes: input.scopes } : {}),
            },
          });
          break;
        case "updatePrice":
          result = await tx.featurePrice.update({
            where: { id: input.id },
            data: {
              ...(input.creditsMilli
                ? { creditsMilli: BigInt(input.creditsMilli) }
                : {}),
              ...(input.unit ? { unit: input.unit } : {}),
              ...(input.per ? { per: BigInt(input.per) } : {}),
            },
          });
          break;
        case "updateRate":
          result = await tx.creditRateVersion.update({
            where: { id: input.id },
            data: {
              creditValueMicros: BigInt(input.creditValueMicros),
            },
          });
          break;
        case "delete": {
          if (input.target === "productRoute") {
            if (!input.productId || !input.routeId) {
              throw new BadRequestException({ code: "INVALID_REQUEST" });
            }
            await tx.productModelRoute.delete({
              where: {
                productId_routeId: {
                  productId: input.productId,
                  routeId: input.routeId,
                },
              },
            });
            result = { id: `${input.productId}_${input.routeId}` };
          } else {
            if (!input.id) {
              throw new BadRequestException({ code: "INVALID_REQUEST" });
            }
            const targetId = input.id;
            switch (input.target) {
              case "product":
                result = await tx.product.delete({ where: { id: targetId } });
                break;
              case "plan":
                result = await tx.plan.delete({ where: { id: targetId } });
                break;
              case "feature":
                result = await tx.productFeature.delete({
                  where: { id: targetId },
                });
                break;
              case "route":
                result = await tx.modelRoute.delete({
                  where: { id: targetId },
                });
                break;
              case "key":
                result = await tx.productApiKey.delete({
                  where: { id: targetId },
                });
                break;
              case "price":
                result = await tx.featurePrice.delete({
                  where: { id: targetId },
                });
                break;
              case "rate":
                result = await tx.creditRateVersion.delete({
                  where: { id: targetId },
                });
                break;
              case "markup":
                result = await tx.markupPolicyVersion.delete({
                  where: { id: targetId },
                });
                break;
              case "routePrice":
                result = await tx.routePriceVersion.delete({
                  where: { id: targetId },
                });
                break;
              case "version":
                result = await tx.planVersion.delete({
                  where: { id: targetId },
                });
                break;
              case "limitPolicy":
                result = await tx.limitPolicy.delete({
                  where: { id: targetId },
                });
                break;
              case "entitlementKey":
                result = await tx.productEntitlementKey.delete({
                  where: { id: targetId },
                });
                break;
              case "creditPack":
                result = await tx.creditPack.delete({
                  where: { id: targetId },
                });
                break;
              case "quotaKey":
                result = await tx.productQuotaKey.delete({
                  where: { id: targetId },
                });
                break;
              case "webhookEndpoint":
                result = await tx.productWebhookEndpoint.delete({
                  where: { id: targetId },
                });
                break;
              default:
                throw new BadRequestException({ code: "INVALID_TARGET" });
            }
          }
          break;
        }
      }
      await tx.adminAuditLog.create({
        data: {
          actorIdentityId,
          action: input.action,
          targetType: inferAuditTargetType(
            input.action,
            "catalog",
            input.action === "delete" ? input.target : undefined,
          ),
          targetId: result.id,
          after: buildAuditAfterSummary(
            input as unknown as Record<string, unknown>,
            result.id,
          ) as Prisma.InputJsonValue,
        },
      });
      return { id: result.id, ...(secret ? { secret } : {}) };
    });
  }
}
