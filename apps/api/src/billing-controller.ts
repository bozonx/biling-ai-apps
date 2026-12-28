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
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from "@nestjs/common";
import { createHash } from "node:crypto";
import {
  walletSchema,
  operationsSchema,
  gatewayCatalogSchema,
  catalogPlansSchema,
  catalogCreditPacksSchema,
  s2sSubscriptionsSchema,
  externalAccountResponseSchema,
  providerCredentialConfigSchema,
  providerCredentialStatusSchema,
  resolvedProductCredentialsSchema,
  resolvedAccountCredentialSchema,
  accountProviderCredentialSummarySchema,
  byokAuthorizeResponseSchema,
  byokUsageResponseSchema,
  providerCredentialTestResultSchema,
} from "@billing/contracts";
import { z } from "zod";
import { Database } from "./database.js";
import { WalletService } from "./wallet.js";
import { ProviderCredentialsService } from "./provider-credentials.js";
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
function pickProductScope(
  value: unknown,
  productCode: string,
): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const record = value as Record<string, unknown>;
  return Object.prototype.hasOwnProperty.call(record, productCode)
    ? { [productCode]: record[productCode] }
    : {};
}
function parseOfferFilters(
  source?: string,
  region?: string,
  currency?: string,
) {
  return {
    ...(source !== undefined
      ? {
          source: parse(
            z.enum(["paddle", "polar", "revenuecat", "manual"]),
            source,
          ),
        }
      : {}),
    ...(region !== undefined
      ? { region: parse(z.string().trim().min(1).max(32), region) }
      : {}),
    ...(currency !== undefined
      ? {
          currency: parse(
            z
              .string()
              .trim()
              .length(3)
              .transform((v) => v.toUpperCase()),
            currency,
          ),
        }
      : {}),
  };
}
@Controller("s2s")
export class BillingController {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(WalletService) private readonly wallets: WalletService,
    @Optional()
    @Inject(ProviderCredentialsService)
    private readonly credentials?: ProviderCredentialsService,
  ) {}

  private requireCredentialsService(): ProviderCredentialsService {
    if (!this.credentials) {
      throw new ServiceUnavailableException({
        code: "CREDENTIALS_SERVICE_UNAVAILABLE",
      });
    }
    return this.credentials;
  }
  private async authorize(
    authorization: string | undefined,
    scope: string | string[],
  ) {
    if (!authorization?.startsWith("Bearer "))
      throw new UnauthorizedException({ code: "INVALID_API_KEY" });
    const keyHash = createHash("sha256")
      .update(authorization.slice(7))
      .digest("hex");
    const key = await this.db.productApiKey.findUnique({
      where: { keyHash },
      include: { product: true },
    });
    const now = new Date();
    if (
      !key ||
      key.status !== "active" ||
      key.revokedAt ||
      (key.expiresAt && key.expiresAt <= now) ||
      key.product.status !== "active"
    )
      throw new UnauthorizedException({ code: "INVALID_API_KEY" });
    const requiredScopes = Array.isArray(scope) ? scope : [scope];
    if (!requiredScopes.some((s) => key.scopes.includes(s)))
      throw new ForbiddenException({ code: "INSUFFICIENT_SCOPE" });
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
    const productId = await this.authorize(auth, [
      "catalog:read",
      "holds:write",
    ]);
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
        displayName: aiModel.displayName,
        contextWindowTokens: aiModel.contextWindowTokens,
        maxOutputTokens: aiModel.maxOutputTokens,
        canUseImages: aiModel.canUseImages,
        canUseTools: aiModel.canUseTools,
        supportsReasoning: aiModel.supportsReasoning,
      })),
      features: features.map((feature) => ({
        id: feature.id,
        key: feature.key,
        defaultModelId: feature.defaultModelId,
      })),
    });
  }
  @Get("catalog/plans")
  async catalogPlans(
    @Headers("authorization") auth: string | undefined,
    @Query("source") source?: string,
    @Query("region") region?: string,
    @Query("currency") currency?: string,
  ) {
    const productId = await this.authorize(auth, [
      "catalog:read",
      "entitlements:read",
    ]);
    const offerFilters = parseOfferFilters(source, region, currency);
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
              where: { isActive: true, ...offerFilters },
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
                creditGrants: pickProductScope(v.creditGrants, product.code),
                trialCreditGrants: pickProductScope(
                  v.trialCreditGrants,
                  product.code,
                ),
                entitlements: pickProductScope(v.entitlements, product.code),
                quotas: pickProductScope(v.quotas, product.code),
                limits: pickProductScope(v.limits, product.code),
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
  @Get("catalog/credit-packs")
  async catalogCreditPacks(
    @Headers("authorization") auth: string | undefined,
    @Query("source") source?: string,
    @Query("region") region?: string,
    @Query("currency") currency?: string,
  ) {
    const productId = await this.authorize(auth, [
      "catalog:read",
      "entitlements:read",
    ]);
    const offerFilters = parseOfferFilters(source, region, currency);
    const packs = await this.db.creditPack.findMany({
      where: { productId, visibility: "public" },
      orderBy: [{ creditsMilli: "asc" }, { createdAt: "asc" }],
      include: {
        offers: {
          where: { isActive: true, ...offerFilters },
          orderBy: [{ amountMicros: "asc" }, { createdAt: "asc" }],
        },
      },
    });
    return catalogCreditPacksSchema.parse(
      json({
        creditPacks: packs.map((pack) => ({
          id: pack.id,
          code: pack.code,
          creditsMilli: pack.creditsMilli,
          validityDays: pack.validityDays,
          display:
            pack.display &&
            typeof pack.display === "object" &&
            !Array.isArray(pack.display)
              ? (pack.display as Record<string, unknown>)
              : {},
          offers: pack.offers.map((o) => ({
            id: o.id,
            source: o.source,
            externalPriceId: o.externalPriceId,
            amountMicros: o.amountMicros,
            currency: o.currency,
            region: o.region,
          })),
        })),
      }),
    );
  }
  @Get("subscriptions/:accountId")
  async subscriptions(
    @Headers("authorization") auth: string | undefined,
    @Param("accountId") accountId: string,
  ) {
    const productId = await this.authorize(auth, [
      "subscriptions:read",
      "entitlements:read",
    ]);
    const parsedAccountId = parse(z.uuid(), accountId);
    const now = new Date();
    const product = await this.db.product.findUniqueOrThrow({
      where: { id: productId },
      select: { code: true },
    });
    const [subscriptions, grants] = await Promise.all([
      this.db.subscription.findMany({
        where: {
          accountId: parsedAccountId,
          status: { in: ["active", "trialing", "past_due", "read_only"] },
          endedAt: null,
          planVersion: {
            plan: { productScope: { has: product.code } },
          },
        },
        include: {
          planVersion: {
            include: { plan: { select: { code: true, name: true } } },
          },
        },
        orderBy: { createdAt: "desc" },
      }),
      this.db.planGrant.findMany({
        where: {
          accountId: parsedAccountId,
          productId,
          status: "active",
          startsAt: { lte: now },
          OR: [{ endsAt: null }, { endsAt: { gt: now } }],
        },
        include: {
          plan: { select: { code: true, name: true } },
          planVersion: {
            select: { plan: { select: { code: true, name: true } } },
          },
        },
        orderBy: { createdAt: "desc" },
      }),
    ]);
    return s2sSubscriptionsSchema.parse(
      json({
        subscriptions: subscriptions.map((s) => ({
          id: s.id,
          source: s.source,
          status: s.status,
          planCode: s.planVersion.plan.code,
          planName: s.planVersion.plan.name,
          planVersionId: s.planVersionId,
          currentPeriodStart: s.currentPeriodStart,
          currentPeriodEnd: s.currentPeriodEnd,
          trialEndsAt: s.trialEndsAt,
          cancelAtPeriodEnd: s.cancelAtPeriodEnd,
        })),
        planGrants: grants.map((g) => ({
          id: g.id,
          source: g.source,
          status: g.status,
          planCode: g.planVersion?.plan.code ?? g.plan?.code ?? null,
          planName: g.planVersion?.plan.name ?? g.plan?.name ?? null,
          startsAt: g.startsAt,
          endsAt: g.endsAt,
        })),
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
    const parsedAccountId = parse(z.uuid(), accountId);
    const balance = await this.wallets.balance(parsedAccountId, productId);
    const buckets = this.db.creditBucket
      ? await this.db.creditBucket.findMany({
          where: {
            accountId: parsedAccountId,
            productId,
            expiredAt: null,
            remainingMilli: { gt: 0n },
          },
          orderBy: [{ expiresAt: "asc" }, { createdAt: "asc" }],
          take: 50,
        })
      : [];
    const availableMilli =
      balance.balanceMilli > balance.heldMilli
        ? balance.balanceMilli - balance.heldMilli
        : 0n;
    return walletSchema.parse(
      json({
        ...balance,
        availableMilli,
        buckets: buckets.map((b) => ({
          id: b.id,
          kind: b.kind,
          grantedMilli: b.grantedMilli,
          remainingMilli: b.remainingMilli,
          expiresAt: b.expiresAt,
          createdAt: b.createdAt,
        })),
      }),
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
  @Get("accounts/external/:subject")
  async findExternalAccount(
    @Headers("authorization") auth: string | undefined,
    @Param("subject") subject: string,
  ) {
    const productId = await this.authorize(auth, [
      "accounts:write",
      "wallets:read",
    ]);
    const parsedSubject = parse(z.string().trim().min(1).max(200), subject);
    const issuer = `product:${productId}`;
    const existing = await this.db.identityBinding.findUnique({
      where: { issuer_subject: { issuer, subject: parsedSubject } },
      include: {
        identity: {
          include: { personalAccount: true },
        },
      },
    });
    if (
      !existing ||
      existing.deletedAt ||
      existing.identity.deletedAt ||
      !existing.identity.personalAccount
    ) {
      throw new NotFoundException({ code: "ACCOUNT_NOT_FOUND" });
    }
    return externalAccountResponseSchema.parse({
      accountId: existing.identity.personalAccount.id,
      identityId: existing.identityId,
      created: false,
    });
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
      if (existing) {
        await tx.identityBinding.update({
          where: { id: existing.id },
          data: { issuer: null, subject: null },
        });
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
  @Post("metering/byok-authorize")
  async authorizeByok(
    @Headers("authorization") auth: string | undefined,
    @Body() body: unknown,
  ) {
    const productId = await this.authorize(auth, "holds:write");
    const input = parse(
      z
        .object({
          accountId: z.uuid(),
          featureId: z.uuid(),
          modelId: z.uuid().optional(),
          actorId: z.uuid().optional(),
        })
        .strict(),
      body,
    );
    return byokAuthorizeResponseSchema.parse(
      json(await this.wallets.authorizeByok(productId, input)),
    );
  }
  @Post("metering/byok-usage")
  async recordByokUsage(
    @Headers("authorization") auth: string | undefined,
    @Headers("idempotency-key") key: string | undefined,
    @Body() body: unknown,
  ) {
    const productId = await this.authorize(auth, "holds:write");
    const input = parse(
      z
        .object({
          accountId: z.uuid(),
          featureId: z.uuid(),
          modelId: z.uuid().optional(),
          actorId: z.uuid().optional(),
          meters: metersSchema,
          rawUsage: z.record(z.string(), z.unknown()).optional(),
          status: z.enum(["ok", "partial", "error"]).default("ok"),
        })
        .strict(),
      body,
    );
    return byokUsageResponseSchema.parse(
      await this.wallets.recordByokUsage(productId, this.key(key), input),
    );
  }
  @Get("credentials/product")
  async productCredentials(@Headers("authorization") auth: string | undefined) {
    const productId = await this.authorize(auth, "credentials:read");
    return resolvedProductCredentialsSchema.parse(
      await this.requireCredentialsService().resolveProductCredentials(
        productId,
      ),
    );
  }
  @Get("credentials/accounts/:accountId/:provider")
  async accountCredential(
    @Headers("authorization") auth: string | undefined,
    @Param("accountId") accountId: string,
    @Param("provider") provider: string,
  ) {
    const productId = await this.authorize(auth, "credentials:read");
    return resolvedAccountCredentialSchema.parse(
      await this.requireCredentialsService().resolveAccountCredential(
        parse(z.uuid(), accountId),
        productId,
        parse(z.string().trim().min(1).max(64), provider),
      ),
    );
  }
  @Get("byok/:accountId")
  async listAccountByok(
    @Headers("authorization") auth: string | undefined,
    @Param("accountId") accountId: string,
  ) {
    const productId = await this.authorize(auth, [
      "byok:write",
      "credentials:read",
    ]);
    return z
      .array(accountProviderCredentialSummarySchema)
      .parse(
        json(
          await this.requireCredentialsService().listAccountCredentials(
            parse(z.uuid(), accountId),
            productId,
          ),
        ),
      );
  }
  @Post("byok/:accountId")
  async upsertAccountByok(
    @Headers("authorization") auth: string | undefined,
    @Param("accountId") accountId: string,
    @Body() body: unknown,
  ) {
    const productId = await this.authorize(auth, "byok:write");
    const input = parse(
      z
        .object({
          provider: z.string().trim().min(1).max(64),
          apiKey: z.string().trim().min(1).max(4096),
          config: providerCredentialConfigSchema.nullable().optional(),
          status: providerCredentialStatusSchema.optional(),
          validate: z.boolean().optional(),
        })
        .strict(),
      body,
    );
    return accountProviderCredentialSummarySchema.parse(
      json(
        await this.requireCredentialsService().upsertAccountCredential(
          parse(z.uuid(), accountId),
          productId,
          input,
        ),
      ),
    );
  }
  @Post("byok/:accountId/:provider/test")
  async testAccountByok(
    @Headers("authorization") auth: string | undefined,
    @Param("accountId") accountId: string,
    @Param("provider") provider: string,
  ) {
    const productId = await this.authorize(auth, [
      "byok:write",
      "credentials:read",
    ]);
    return providerCredentialTestResultSchema.parse(
      json(
        await this.requireCredentialsService().testAccountCredential(
          parse(z.uuid(), accountId),
          productId,
          parse(z.string().trim().min(1).max(64), provider),
        ),
      ),
    );
  }
  @Post("byok/:accountId/:provider/delete")
  async deleteAccountByok(
    @Headers("authorization") auth: string | undefined,
    @Param("accountId") accountId: string,
    @Param("provider") provider: string,
  ) {
    const productId = await this.authorize(auth, "byok:write");
    return json(
      await this.requireCredentialsService().deleteAccountCredential(
        parse(z.uuid(), accountId),
        productId,
        parse(z.string().trim().min(1).max(64), provider),
      ),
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
  @Post("holds/:holdId/extend")
  async extendHold(
    @Headers("authorization") auth: string | undefined,
    @Param("holdId") holdId: string,
    @Body() body?: unknown,
  ) {
    const productId = await this.authorize(auth, "holds:write");
    const parsedBody =
      body === undefined ||
      (typeof body === "object" &&
        body !== null &&
        Object.keys(body).length === 0)
        ? {}
        : parse(
            z
              .object({
                extendSec: z.number().int().min(1).max(3600).optional(),
                meters: metersSchema.optional(),
              })
              .strict(),
            body,
          );
    return json(
      await this.wallets.extendHold(
        productId,
        parse(z.uuid(), holdId),
        parsedBody.extendSec,
        parsedBody.meters,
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
