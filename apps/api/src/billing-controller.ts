import { metersSchema, meteredUsageSchema } from "./metering.js";
import { json } from "./json.js";
import {
  Body,
  Controller,
  Get,
  Headers,
  Inject,
  Param,
  Query,
  Post,
  UnauthorizedException,
  ForbiddenException,
  BadRequestException,
} from "@nestjs/common";
import { createHash } from "node:crypto";
import {
  walletSchema,
  operationsSchema,
  gatewayCatalogSchema,
  catalogPlansSchema,
  externalAccountResponseSchema,
} from "@billing/contracts";
import { z } from "zod";
import { Database } from "./database.js";
import { WalletService } from "./wallet.js";
const amount = z
  .string()
  .regex(/^[1-9][0-9]{0,18}$/)
  .refine((value) => BigInt(value) <= 9223372036854775807n);
const grantSchema = z
  .object({
    accountId: z.uuid(),
    amountMilli: amount,
    creditRateVersionId: z.uuid(),
  })
  .strict();
const reserveSchema = z
  .object({
    accountId: z.uuid(),
    amountMilli: amount,
    featureId: z.uuid(),
    actorId: z.uuid().optional(),
    estimatedCostNanos: z
      .string()
      .regex(/^(0|[1-9][0-9]{0,18})$/)
      .refine((v) => BigInt(v) <= 9223372036854775807n)
      .optional(),
  })
  .strict();
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success)
    throw new BadRequestException({ code: "INVALID_REQUEST" });
  return result.data;
}
@Controller("s2s")
export class BillingController {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(WalletService) private readonly wallets: WalletService,
  ) {}
  private async authorize(authorization: string | undefined, scope: string) {
    if (!authorization?.startsWith("Bearer "))
      throw new UnauthorizedException({ code: "INVALID_API_KEY" });
    const keyHash = createHash("sha256")
      .update(authorization.slice(7))
      .digest("hex");
    const key = await this.db.productApiKey.findUnique({
      where: { keyHash },
      include: { product: true },
    });
    if (
      !key ||
      key.status !== "active" ||
      key.revokedAt ||
      key.product.status !== "active"
    )
      throw new UnauthorizedException({ code: "INVALID_API_KEY" });
    if (!key.scopes.includes(scope))
      throw new ForbiddenException({ code: "INSUFFICIENT_SCOPE" });
    const now = new Date();
    const cutoff = new Date(now.getTime() - 60_000);
    if (!key.lastUsedAt || key.lastUsedAt < cutoff) {
      await this.db.productApiKey.updateMany({
        where: {
          id: key.id,
          OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: cutoff } }],
        },
        data: { lastUsedAt: now },
      });
    }
    return key.productId;
  }
  private key(value: unknown) {
    return parse(z.string().min(1).max(200), value);
  }
  @Get("catalog/models")
  async catalogModels(@Headers("authorization") auth: string | undefined) {
    const productId = await this.authorize(auth, "holds:write");
    const now = new Date();
    const [productModels, features] = await Promise.all([
      this.db.productAiModel.findMany({
        where: {
          productId,
          isActive: true,
          aiModel: { status: { not: "disabled" } },
        },
        include: {
          aiModel: {
            include: {
              priceVersions: {
                where: {
                  publishedAt: { not: null },
                  effectiveFrom: { lte: now },
                },
                select: { id: true },
                take: 1,
              },
            },
          },
        },
        orderBy: [
          { aiModel: { provider: "asc" } },
          { aiModel: { model: "asc" } },
        ],
      }),
      this.db.productFeature.findMany({
        where: { productId, status: "active", pricing: "metered" },
        orderBy: { key: "asc" },
      }),
    ]);
    return gatewayCatalogSchema.parse({
      models: productModels.map(({ aiModel }) => ({
        id: aiModel.id,
        provider: aiModel.provider,
        model: aiModel.model,
        variant: aiModel.variant,
        kind: aiModel.kind,
        status: aiModel.status,
        hasActivePrice: aiModel.priceVersions.length > 0,
      })),
      features: features.map((feature) => ({
        id: feature.id,
        key: feature.key,
        defaultModelId: feature.defaultModelId,
      })),
    });
  }
  @Get("catalog/plans")
  async catalogPlans(@Headers("authorization") auth: string | undefined) {
    const productId = await this.authorize(auth, "entitlements:read");
    const product = await this.db.product.findUniqueOrThrow({
      where: { id: productId },
      select: { code: true },
    });
    const now = new Date();
    const plans = await this.db.plan.findMany({
      where: {
        visibility: "public",
        productScope: { has: product.code },
      },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      include: {
        versions: {
          where: {
            publishedAt: { not: null },
            revokedAt: null,
            effectiveFrom: { lte: now },
            OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
          },
          orderBy: [{ effectiveFrom: "desc" }, { version: "desc" }],
          take: 1,
          include: {
            offers: {
              where: { isActive: true },
              orderBy: [{ amountMicros: "asc" }, { createdAt: "asc" }],
            },
          },
        },
      },
    });
    return catalogPlansSchema.parse(
      json({
        plans: plans
          .filter((p) => p.versions.length > 0)
          .map((p) => {
            const v = p.versions[0]!;
            return {
              id: p.id,
              code: p.code,
              name: p.name,
              kind: p.kind,
              productScope: p.productScope,
              sortOrder: p.sortOrder,
              display:
                p.display &&
                typeof p.display === "object" &&
                !Array.isArray(p.display)
                  ? (p.display as Record<string, unknown>)
                  : {},
              activeVersion: {
                id: v.id,
                version: v.version,
                creditGrantInterval: v.creditGrantInterval,
                creditGrantIntervalCount: v.creditGrantIntervalCount,
                creditGrants:
                  v.creditGrants &&
                  typeof v.creditGrants === "object" &&
                  !Array.isArray(v.creditGrants)
                    ? (v.creditGrants as Record<string, unknown>)
                    : {},
                trialCreditGrants:
                  v.trialCreditGrants &&
                  typeof v.trialCreditGrants === "object" &&
                  !Array.isArray(v.trialCreditGrants)
                    ? (v.trialCreditGrants as Record<string, unknown>)
                    : {},
                entitlements:
                  v.entitlements &&
                  typeof v.entitlements === "object" &&
                  !Array.isArray(v.entitlements)
                    ? (v.entitlements as Record<string, unknown>)
                    : {},
                quotas:
                  v.quotas &&
                  typeof v.quotas === "object" &&
                  !Array.isArray(v.quotas)
                    ? (v.quotas as Record<string, unknown>)
                    : {},
                limits:
                  v.limits &&
                  typeof v.limits === "object" &&
                  !Array.isArray(v.limits)
                    ? (v.limits as Record<string, unknown>)
                    : {},
                effectiveFrom: v.effectiveFrom,
                offers: v.offers.map((o) => ({
                  id: o.id,
                  source: o.source,
                  interval: o.interval,
                  intervalCount: o.intervalCount,
                  trialDays: o.trialDays,
                  externalPriceId: o.externalPriceId,
                  amountMicros: o.amountMicros,
                  currency: o.currency,
                  region: o.region,
                })),
              },
            };
          }),
      }),
    );
  }
  @Get("entitlements/:accountId")
  async entitlements(
    @Headers("authorization") auth: string | undefined,
    @Param("accountId") accountId: string,
  ) {
    const productId = await this.authorize(auth, "entitlements:read");
    return {
      entitlements: await this.wallets.entitlements(
        parse(z.uuid(), accountId),
        productId,
      ),
    };
  }
  @Get("usage/:accountId")
  async usage(
    @Headers("authorization") auth: string | undefined,
    @Param("accountId") accountId: string,
    @Query("before") before?: string,
  ) {
    const productId = await this.authorize(auth, "usage:read");
    return json(
      await this.wallets.usage(
        parse(z.uuid(), accountId),
        productId,
        before === undefined ? undefined : parse(z.uuid(), before),
      ),
    );
  }
  @Get("wallets/:accountId")
  async balance(
    @Headers("authorization") auth: string | undefined,
    @Param("accountId") accountId: string,
  ) {
    const productId = await this.authorize(auth, "wallets:read");
    return walletSchema.parse(
      json(await this.wallets.balance(parse(z.uuid(), accountId), productId)),
    );
  }
  @Get("wallets/:accountId/operations")
  async history(
    @Headers("authorization") auth: string | undefined,
    @Param("accountId") accountId: string,
    @Query("before") before?: string,
  ) {
    const productId = await this.authorize(auth, "wallets:read");
    const cursor =
      before === undefined
        ? undefined
        : parse(z.string().regex(/^[1-9][0-9]{0,18}$/), before);
    return operationsSchema.parse(
      json(
        await this.wallets.history(
          parse(z.uuid(), accountId),
          productId,
          cursor,
        ),
      ),
    );
  }
  @Post("accounts/external")
  async ensureExternalAccount(
    @Headers("authorization") auth: string | undefined,
    @Body() body: unknown,
  ) {
    const productId = await this.authorize(auth, "accounts:write");
    const input = parse(
      z
        .object({
          subject: z.string().trim().min(1).max(200),
          email: z.string().trim().email().max(320).optional(),
          displayName: z.string().trim().min(1).max(120).optional(),
          country: z
            .string()
            .trim()
            .length(2)
            .transform((v) => v.toUpperCase())
            .optional(),
          locale: z.string().trim().min(2).max(20).optional(),
        })
        .strict(),
      body,
    );
    const issuer = `product:${productId}`;
    const result = await this.db.$transaction(async (tx) => {
      const existing = await tx.identityBinding.findUnique({
        where: { issuer_subject: { issuer, subject: input.subject } },
        include: {
          identity: {
            include: { personalAccount: true },
          },
        },
      });
      if (existing && !existing.deletedAt && !existing.identity.deletedAt) {
        if (existing.identity.personalAccount) {
          return {
            accountId: existing.identity.personalAccount.id,
            identityId: existing.identityId,
            created: false,
          };
        }
        const account = await tx.billingAccount.create({
          data: {
            kind: "personal",
            ownerIdentityId: existing.identityId,
            personalOwnerId: existing.identityId,
            email: input.email ?? null,
            country: input.country ?? null,
            locale: input.locale ?? "en-US",
          },
        });
        return {
          accountId: account.id,
          identityId: existing.identityId,
          created: true,
        };
      }
      const identity = await tx.identity.create({
        data: {
          displayName: input.displayName ?? null,
        },
      });
      await tx.identityBinding.create({
        data: {
          identityId: identity.id,
          issuer,
          subject: input.subject,
        },
      });
      const account = await tx.billingAccount.create({
        data: {
          kind: "personal",
          ownerIdentityId: identity.id,
          personalOwnerId: identity.id,
          email: input.email ?? null,
          country: input.country ?? null,
          locale: input.locale ?? "en-US",
        },
      });
      return {
        accountId: account.id,
        identityId: identity.id,
        created: true,
      };
    });
    return externalAccountResponseSchema.parse(result);
  }
  @Post("credits/grant")
  async grant(
    @Headers("authorization") auth: string | undefined,
    @Headers("idempotency-key") key: string | undefined,
    @Body() body: unknown,
  ) {
    const productId = await this.authorize(auth, "credits:grant");
    return json(
      await this.wallets.grant(
        productId,
        this.key(key),
        parse(grantSchema, body),
      ),
    );
  }
  @Post("metering/:holdId/discrepancy")
  async discrepancy(
    @Headers("authorization") auth: string | undefined,
    @Param("holdId") holdId: string,
    @Body() body: unknown,
  ) {
    const productId = await this.authorize(auth, "holds:write");
    const input = parse(
      z
        .object({
          reason: z.enum(["provider_outcome_unknown", "delivery_delayed"]),
        })
        .strict(),
      body,
    );
    const hold = await this.db.creditHold.findFirst({
      where: { id: parse(z.uuid(), holdId), productId },
    });
    if (!hold) throw new BadRequestException({ code: "HOLD_NOT_FOUND" });
    return json(
      await this.db.adminTask.upsert({
        where: { dedupeKey: `gateway:${hold.id}` },
        update: {},
        create: {
          kind: "gateway_reconciliation",
          dedupeKey: `gateway:${hold.id}`,
          accountId: hold.accountId,
          details: { holdId: hold.id, reason: input.reason },
        },
      }),
    );
  }
  @Post("metering/reserve")
  async reserveMetered(
    @Headers("authorization") auth: string | undefined,
    @Headers("idempotency-key") key: string | undefined,
    @Body() body: unknown,
  ) {
    const productId = await this.authorize(auth, "holds:write");
    return json(
      await this.wallets.reserveMetered(
        productId,
        this.key(key),
        parse(
          z
            .object({
              accountId: z.uuid(),
              featureId: z.uuid(),
              modelId: z.uuid().optional(),
              actorId: z.uuid().optional(),
              meters: metersSchema,
            })
            .strict(),
          body,
        ),
      ),
    );
  }
  @Post("metering/:holdId/commit")
  async commitMetered(
    @Headers("authorization") auth: string | undefined,
    @Param("holdId") holdId: string,
    @Body() body: unknown,
  ) {
    const productId = await this.authorize(auth, "holds:write");
    return json(
      await this.wallets.close(
        productId,
        parse(z.uuid(), holdId),
        "commit",
        undefined,
        parse(meteredUsageSchema, body),
      ),
    );
  }
  @Post("holds")
  async reserve(
    @Headers("authorization") auth: string | undefined,
    @Headers("idempotency-key") key: string | undefined,
    @Body() body: unknown,
  ) {
    const productId = await this.authorize(auth, "holds:write");
    return json(
      await this.wallets.reserve(
        productId,
        this.key(key),
        parse(reserveSchema, body),
      ),
    );
  }
  @Post("holds/:holdId/:action")
  async close(
    @Headers("authorization") auth: string | undefined,
    @Param("holdId") holdId: string,
    @Param("action") action: string,
    @Body() body?: unknown,
  ) {
    const productId = await this.authorize(auth, "holds:write");
    return json(
      await this.wallets.close(
        productId,
        parse(z.uuid(), holdId),
        parse(z.enum(["commit", "release"]), action),
        body === undefined ||
          (typeof body === "object" &&
            body !== null &&
            Object.keys(body).length === 0)
          ? undefined
          : parse(
              z
                .object({
                  creditsMilli: z
                    .string()
                    .regex(/^(0|[1-9][0-9]{0,18})$/)
                    .transform(BigInt),
                  costNanos: z
                    .string()
                    .regex(/^(0|[1-9][0-9]{0,18})$/)
                    .refine((v) => BigInt(v) <= 9223372036854775807n)
                    .transform(BigInt),
                })
                .strict(),
              body,
            ),
      ),
    );
  }
}
