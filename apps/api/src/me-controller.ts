import { requireWritableAccount } from "./account-deletion.js";
import { json } from "./json.js";
import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  Inject,
  NotFoundException,
  Optional,
  Param,
  Post,
  Query,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import { z } from "zod";
import {
  accountContextSchema,
  accountProviderCredentialSummarySchema,
  dailyUsageSchema,
  meBillingSchema,
  meEntitlementsSchema,
  operationsSchema,
  providerCredentialConfigSchema,
  providerCredentialStatusSchema,
  usageSchema,
  walletSchema,
} from "@billing/contracts";
import { Database } from "./database.js";
import { WalletService } from "./wallet.js";
import { ProviderCredentialsService } from "./provider-credentials.js";
import { CatalogService } from "./catalog.js";
import {
  OidcJwtVerifier,
  parseOidcProductClients,
  readUserOidcConfig,
} from "./oidc.js";
import { IdentityResolverService } from "./identity-resolver.js";

@Controller("me")
export class MeController {
  private readonly oidc: OidcJwtVerifier;
  private readonly identityResolver: IdentityResolverService;
  private readonly catalogService: CatalogService;

  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(WalletService) private readonly wallets: WalletService,
    @Optional()
    @Inject(ProviderCredentialsService)
    private readonly credentials?: ProviderCredentialsService,
    @Optional()
    @Inject(OidcJwtVerifier)
    oidcVerifier?: OidcJwtVerifier,
    @Optional()
    @Inject(IdentityResolverService)
    resolver?: IdentityResolverService,
    @Optional()
    @Inject(CatalogService)
    catalog?: CatalogService,
  ) {
    this.oidc = oidcVerifier ?? new OidcJwtVerifier();
    this.identityResolver =
      resolver ?? new IdentityResolverService(db, this.oidc, wallets);
    this.catalogService = catalog ?? new CatalogService(db);
  }

  private requireCredentialsService(): ProviderCredentialsService {
    if (!this.credentials) {
      throw new ServiceUnavailableException({
        code: "CREDENTIALS_SERVICE_UNAVAILABLE",
      });
    }
    return this.credentials;
  }

  private extractPlanCreditGrant(
    creditGrants: unknown,
    productCode: string,
  ): bigint {
    if (
      !creditGrants ||
      typeof creditGrants !== "object" ||
      Array.isArray(creditGrants)
    ) {
      return 0n;
    }
    const raw = (creditGrants as Record<string, unknown>)[productCode];
    if (typeof raw === "bigint") return raw > 0n ? raw : 0n;
    if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
      return BigInt(Math.trunc(raw));
    }
    if (typeof raw === "string" && /^\d+$/.test(raw.trim())) {
      const value = BigInt(raw.trim());
      return value > 0n ? value : 0n;
    }
    return 0n;
  }

  private computeCreditSummary(params: {
    buckets: ReadonlyArray<{
      kind: string;
      grantedMilli: bigint;
      remainingMilli: bigint;
    }>;
    heldMilli: bigint;
    planCreditGrantMilli: bigint;
  }): {
    planQuotaMilli: bigint;
    planRemainingMilli: bigint;
    extraRemainingMilli: bigint;
    extraGrantedMilli: bigint;
  } {
    let planBucketGranted = 0n;
    let planBucketRemaining = 0n;
    let extraGranted = 0n;
    let extraRemaining = 0n;

    for (const bucket of params.buckets) {
      if (bucket.kind === "plan" || bucket.kind === "trial") {
        planBucketGranted += bucket.grantedMilli;
        planBucketRemaining += bucket.remainingMilli;
      } else {
        extraGranted += bucket.grantedMilli;
        extraRemaining += bucket.remainingMilli;
      }
    }

    let remainingHold = params.heldMilli > 0n ? params.heldMilli : 0n;
    const planHold =
      remainingHold < planBucketRemaining ? remainingHold : planBucketRemaining;
    const planRemainingMilli = planBucketRemaining - planHold;
    remainingHold -= planHold;

    const extraHold =
      remainingHold < extraRemaining ? remainingHold : extraRemaining;
    const extraRemainingMilli = extraRemaining - extraHold;

    const planQuotaMilli =
      planBucketGranted > params.planCreditGrantMilli
        ? planBucketGranted
        : params.planCreditGrantMilli;

    return {
      planQuotaMilli,
      planRemainingMilli,
      extraRemainingMilli,
      extraGrantedMilli: extraGranted,
    };
  }

  private extractProductAppUrl(display: unknown): string | null {
    if (!display || typeof display !== "object" || Array.isArray(display)) {
      return null;
    }
    const record = display as Record<string, unknown>;
    const raw = record.appUrl ?? record.url;
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    return /^https?:\/\//i.test(trimmed) ? trimmed : null;
  }

  private async loadProductNames(
    codes: Iterable<string>,
  ): Promise<Record<string, string>> {
    const unique = Array.from(new Set(codes)).filter((c) => c.length > 0);
    if (unique.length === 0) return {};
    const rows = await this.db.product.findMany({
      where: { code: { in: unique } },
      select: { code: true, name: true },
    });
    const map: Record<string, string> = {};
    for (const row of rows) map[row.code] = row.name;
    return map;
  }

  private async resolveProductIdByCode(productCode: string): Promise<string> {
    const normalized = productCode.trim();
    if (!normalized) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    const product = await this.db.product.findUnique({
      where: { code: normalized },
      select: { id: true, status: true },
    });
    if (!product || product.status !== "active") {
      throw new NotFoundException({ code: "PRODUCT_NOT_FOUND" });
    }
    return product.id;
  }

  private async resolveDefaultProductId(
    productIdQuery: string | undefined,
    productCodeQuery: string | undefined,
    clientId: string | undefined,
  ): Promise<string> {
    if (productIdQuery) {
      const parsed = z.uuid().safeParse(productIdQuery);
      if (!parsed.success) {
        throw new BadRequestException({ code: "INVALID_REQUEST" });
      }
      return parsed.data;
    }

    if (productCodeQuery) {
      return this.resolveProductIdByCode(productCodeQuery);
    }

    if (clientId) {
      const mappedCode = parseOidcProductClients().get(clientId);
      if (mappedCode) {
        const mappedProduct = await this.db.product.findUnique({
          where: { code: mappedCode },
          select: { id: true, status: true },
        });
        if (mappedProduct && mappedProduct.status === "active") {
          return mappedProduct.id;
        }
      }
    }

    const devProductId = z.uuid().safeParse(process.env.DEV_PRODUCT_ID);
    if (devProductId.success) {
      const devProduct = await this.db.product.findUnique({
        where: { id: devProductId.data },
        select: { id: true },
      });
      if (devProduct) return devProduct.id;
    }

    const firstActive = await this.db.product.findFirst({
      where: { status: "active" },
      orderBy: { createdAt: "asc" },
      select: { id: true },
    });
    if (!firstActive) {
      throw new NotFoundException({ code: "PRODUCT_NOT_FOUND" });
    }
    return firstActive.id;
  }

  private async context(
    authorization?: string,
    productIdQuery?: string,
    options?: {
      allowSuspended?: boolean;
      idToken?: string;
      productCodeQuery?: string;
    },
  ): Promise<{ accountId: string; productId: string }> {
    const allowSuspended = options?.allowSuspended === true;
    const productCodeQuery = options?.productCodeQuery;
    if (authorization !== undefined) {
      if (!authorization.startsWith("Bearer ")) {
        throw new UnauthorizedException({ code: "AUTH_REQUIRED" });
      }
      const token = authorization.slice(7).trim();
      const oidcConfig = readUserOidcConfig();
      if (!token || !oidcConfig) {
        throw new UnauthorizedException({ code: "AUTH_REQUIRED" });
      }
      let claims;
      try {
        claims = await this.oidc.verify(token, oidcConfig);
      } catch {
        throw new UnauthorizedException({ code: "INVALID_TOKEN" });
      }
      let email = claims.email;
      let emailVerified = claims.emailVerified;
      let displayName = claims.name;
      const trimmedIdToken = options?.idToken?.trim();
      if (
        trimmedIdToken &&
        (email === undefined ||
          emailVerified === undefined ||
          displayName === undefined)
      ) {
        const idTokenClaims = await this.oidc.verifyIdToken(
          trimmedIdToken,
          oidcConfig,
          { subject: claims.subject, clientId: claims.clientId },
        );
        if (idTokenClaims) {
          email = email ?? idTokenClaims.email;
          emailVerified = emailVerified ?? idTokenClaims.emailVerified;
          displayName = displayName ?? idTokenClaims.name;
        }
      }
      const productId = await this.resolveDefaultProductId(
        productIdQuery,
        productCodeQuery,
        claims.clientId,
      );
      const resolved = await this.identityResolver.resolveOrCreate({
        issuer: claims.issuer,
        subject: claims.subject,
        email,
        emailVerified,
        displayName,
        accessToken: token,
        oidcConfig,
        productId,
        requireActive: !allowSuspended,
      });
      if (allowSuspended && resolved.status === "deleted") {
        throw new ForbiddenException({ code: "ACCOUNT_DELETED" });
      }
      return { accountId: resolved.accountId, productId };
    }

    if (
      process.env.NODE_ENV !== "production" &&
      process.env.DEV_ACCOUNT_ENABLED === "true"
    ) {
      const defaultProductId = z.uuid().parse(process.env.DEV_PRODUCT_ID);
      const productId = productIdQuery
        ? this.resolveProductId(productIdQuery, defaultProductId)
        : productCodeQuery
          ? await this.resolveProductIdByCode(productCodeQuery)
          : defaultProductId;
      return {
        accountId: z.uuid().parse(process.env.DEV_ACCOUNT_ID),
        productId,
      };
    }

    throw new UnauthorizedException({ code: "AUTH_REQUIRED" });
  }

  private resolveProductId(productId: string | undefined, fallback: string) {
    if (!productId) return fallback;
    const parsed = z.uuid().safeParse(productId);
    if (!parsed.success)
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    return parsed.data;
  }

  @Get()
  async account(
    @Headers("authorization") auth?: string,
    @Query("productId") productIdQuery?: string,
    @Headers("x-oidc-id-token") idToken?: string,
    @Query("productCode") productCodeQuery?: string,
  ) {
    const { accountId, productId } = await this.context(auth, productIdQuery, {
      allowSuspended: true,
      idToken,
      productCodeQuery,
    });
    const now = new Date();
    const [acc, activeSubscriptions, activeGrants, activeBuckets] =
      await Promise.all([
        this.db.billingAccount.findUnique({
          where: { id: accountId },
          include: {
            owner: { select: { displayName: true } },
            wallets: {
              include: {
                product: {
                  select: { id: true, code: true, name: true, display: true },
                },
              },
              orderBy: { product: { code: "asc" } },
            },
          },
        }),
        this.db.subscription.findMany({
          where: {
            accountId,
            status: { in: ["active", "trialing", "past_due", "read_only"] },
            endedAt: null,
          },
          include: {
            planVersion: {
              select: {
                creditGrants: true,
                plan: { select: { name: true, productScope: true } },
              },
            },
          },
          orderBy: { createdAt: "desc" },
        }),
        this.db.planGrant.findMany({
          where: {
            accountId,
            status: "active",
            startsAt: { lte: now },
            OR: [{ endsAt: null }, { endsAt: { gt: now } }],
          },
          include: {
            plan: { select: { name: true } },
            planVersion: {
              select: {
                creditGrants: true,
                plan: { select: { name: true } },
              },
            },
          },
          orderBy: { createdAt: "desc" },
        }),
        this.db.creditBucket?.findMany({
          where: {
            accountId,
            expiredAt: null,
            remainingMilli: { gt: 0n },
            OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
          },
          select: {
            productId: true,
            kind: true,
            grantedMilli: true,
            remainingMilli: true,
          },
        }) ?? Promise.resolve([]),
      ]);
    if (!acc) throw new NotFoundException({ code: "ACCOUNT_NOT_FOUND" });
    return accountContextSchema.parse(
      json({
        accountId,
        productId,
        email: acc.email,
        emailVerified: acc.emailVerifiedAt !== null,
        displayName: acc.owner?.displayName ?? null,
        country: acc.country,
        locale: acc.locale,
        status: acc.status,
        products: acc.wallets.map((w) => {
          const sub = activeSubscriptions.find((s) =>
            s.planVersion.plan.productScope.includes(w.product.code),
          );
          const grant = activeGrants.find((g) => g.productId === w.product.id);
          const activePlanName =
            sub?.planVersion.plan.name ??
            grant?.planVersion?.plan.name ??
            grant?.plan?.name ??
            null;
          const planCreditGrantMilli =
            this.extractPlanCreditGrant(
              sub?.planVersion.creditGrants,
              w.product.code,
            ) ||
            this.extractPlanCreditGrant(
              grant?.planVersion?.creditGrants,
              w.product.code,
            );
          const summary = this.computeCreditSummary({
            buckets: activeBuckets.filter((b) => b.productId === w.product.id),
            heldMilli: w.heldMilli,
            planCreditGrantMilli,
          });
          return {
            productId: w.product.id,
            productCode: w.product.code,
            productName: w.product.name,
            balanceMilli: w.balanceMilli,
            heldMilli: w.heldMilli,
            debtMilli: w.debtMilli,
            ...summary,
            appUrl: this.extractProductAppUrl(w.product.display),
            activePlanName,
            display:
              w.product.display &&
              typeof w.product.display === "object" &&
              !Array.isArray(w.product.display)
                ? (w.product.display as Record<string, unknown>)
                : undefined,
          };
        }),
      }),
    );
  }

  @Post("profile")
  async updateProfile(
    @Body() body: unknown,
    @Headers("authorization") auth?: string,
  ) {
    const { accountId } = await this.context(auth);
    const parsed = z
      .object({
        displayName: z.string().trim().max(120).nullable().optional(),
        email: z.string().trim().email().max(320).nullable().optional(),
        country: z
          .string()
          .trim()
          .length(2)
          .transform((v) => v.toUpperCase())
          .nullable()
          .optional(),
        locale: z.string().trim().min(2).max(20).optional(),
      })
      .strict()
      .safeParse(body);
    if (!parsed.success)
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    const input = parsed.data;
    await this.db.$transaction(async (tx) => {
      const existing = await requireWritableAccount(tx, accountId);
      await tx.billingAccount.update({
        where: { id: accountId },
        data: {
          ...(input.email !== undefined ? { email: input.email || null } : {}),
          ...(input.email !== undefined &&
          (input.email || null) !== existing.email
            ? { emailVerifiedAt: null }
            : {}),
          ...(input.country !== undefined
            ? { country: input.country || null }
            : {}),
          ...(input.locale !== undefined ? { locale: input.locale } : {}),
        },
      });
      if (input.displayName !== undefined && existing.ownerIdentityId) {
        await tx.identity.update({
          where: { id: existing.ownerIdentityId },
          data: { displayName: input.displayName || null },
        });
      }
    });
    return this.account(auth);
  }

  @Get("wallet")
  async wallet(
    @Query("productId") productIdQuery?: string,
    @Query("productCode") productCodeQuery?: string,
    @Headers("authorization") auth?: string,
  ) {
    const { accountId, productId } = await this.context(auth, productIdQuery, {
      productCodeQuery,
    });
    const now = new Date();
    const balance = await this.wallets.balance(accountId, productId);
    const [buckets, product, activeSubscriptions, activeGrants] =
      await Promise.all([
        this.db.creditBucket.findMany({
          where: {
            accountId,
            productId,
            expiredAt: null,
            remainingMilli: { gt: 0n },
            OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
          },
          orderBy: [{ expiresAt: "asc" }, { createdAt: "asc" }],
          take: 50,
        }),
        this.db.product.findUnique({
          where: { id: productId },
          select: { code: true },
        }),
        this.db.subscription.findMany({
          where: {
            accountId,
            status: { in: ["active", "trialing", "past_due", "read_only"] },
            endedAt: null,
          },
          include: {
            planVersion: {
              select: {
                creditGrants: true,
                plan: { select: { productScope: true } },
              },
            },
          },
          orderBy: { createdAt: "desc" },
        }),
        this.db.planGrant.findMany({
          where: {
            accountId,
            productId,
            status: "active",
            startsAt: { lte: now },
            OR: [{ endsAt: null }, { endsAt: { gt: now } }],
          },
          include: {
            planVersion: { select: { creditGrants: true } },
          },
          orderBy: { createdAt: "desc" },
        }),
      ]);
    const productCode = product?.code ?? "";
    const sub = productCode
      ? activeSubscriptions.find((s) =>
          s.planVersion.plan.productScope.includes(productCode),
        )
      : undefined;
    const grant = activeGrants[0];
    const planCreditGrantMilli = productCode
      ? this.extractPlanCreditGrant(
          sub?.planVersion.creditGrants,
          productCode,
        ) ||
        this.extractPlanCreditGrant(
          grant?.planVersion?.creditGrants,
          productCode,
        )
      : 0n;
    const summary = this.computeCreditSummary({
      buckets,
      heldMilli: balance.heldMilli,
      planCreditGrantMilli,
    });
    return walletSchema.parse(
      json({
        ...balance,
        ...summary,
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

  @Get("operations")
  async operations(
    @Query("productId") productIdQuery?: string,
    @Query("productCode") productCodeQuery?: string,
    @Query("before") before?: string,
    @Headers("authorization") auth?: string,
  ) {
    const { accountId, productId } = await this.context(auth, productIdQuery, {
      productCodeQuery,
    });
    let cursor: string | undefined;
    if (before !== undefined) {
      const parsed = z
        .string()
        .regex(/^[1-9][0-9]{0,18}$/)
        .safeParse(before);
      if (!parsed.success)
        throw new BadRequestException({ code: "INVALID_REQUEST" });
      cursor = parsed.data;
    }
    return operationsSchema.parse(
      json(await this.wallets.history(accountId, productId, cursor)),
    );
  }

  @Get("limits")
  async limits(
    @Query("productId") productIdQuery?: string,
    @Query("productCode") productCodeQuery?: string,
    @Headers("authorization") auth?: string,
  ) {
    const { accountId, productId } = await this.context(auth, productIdQuery, {
      productCodeQuery,
    });
    return json(await this.wallets.limits(accountId, productId));
  }

  @Get("entitlements")
  async entitlements(
    @Query("productId") productIdQuery?: string,
    @Query("productCode") productCodeQuery?: string,
    @Headers("authorization") auth?: string,
  ) {
    const { accountId, productId } = await this.context(auth, productIdQuery, {
      productCodeQuery,
    });
    const now = new Date();
    const product = await this.db.product.findUnique({
      where: { id: productId },
      select: { code: true },
    });
    const [entitlements, grants, subscriptions] = await Promise.all([
      this.wallets.entitlements(accountId, productId),
      this.db.planGrant.findMany({
        where: {
          accountId,
          productId,
          status: "active",
          startsAt: { lte: now },
          OR: [{ endsAt: null }, { endsAt: { gt: now } }],
        },
        include: {
          plan: {
            select: { code: true, name: true, kind: true, productScope: true },
          },
          planVersion: {
            select: {
              plan: {
                select: {
                  code: true,
                  name: true,
                  kind: true,
                  productScope: true,
                },
              },
            },
          },
        },
        orderBy: { createdAt: "desc" },
      }),
      product
        ? this.db.subscription.findMany({
            where: {
              accountId,
              status: { in: ["active", "trialing", "past_due", "read_only"] },
              endedAt: null,
              planVersion: {
                plan: { productScope: { has: product.code } },
              },
            },
            include: {
              planVersion: {
                include: {
                  plan: {
                    select: {
                      code: true,
                      name: true,
                      kind: true,
                      productScope: true,
                    },
                  },
                },
              },
            },
            orderBy: { createdAt: "desc" },
          })
        : Promise.resolve([]),
    ]);
    const scopeCodes: string[] = [];
    for (const s of subscriptions) {
      scopeCodes.push(...s.planVersion.plan.productScope);
    }
    for (const g of grants) {
      const scope = g.planVersion?.plan.productScope ?? g.plan?.productScope;
      if (scope) scopeCodes.push(...scope);
    }
    const productNames = await this.loadProductNames(scopeCodes);
    return meEntitlementsSchema.parse(
      json({
        entitlements,
        planGrants: grants.map((g) => ({
          id: g.id,
          source: g.source,
          status: g.status,
          planCode: g.planVersion?.plan.code ?? g.plan?.code ?? null,
          planName: g.planVersion?.plan.name ?? g.plan?.name ?? null,
          planKind: g.planVersion?.plan.kind ?? g.plan?.kind ?? null,
          productScope:
            g.planVersion?.plan.productScope ?? g.plan?.productScope ?? [],
          startsAt: g.startsAt,
          endsAt: g.endsAt,
        })),
        subscriptions: subscriptions.map((s) => ({
          id: s.id,
          status: s.status,
          planCode: s.planVersion.plan.code,
          planName: s.planVersion.plan.name,
          planKind: s.planVersion.plan.kind,
          productScope: s.planVersion.plan.productScope,
          currentPeriodEnd: s.currentPeriodEnd,
          cancelAtPeriodEnd: s.cancelAtPeriodEnd,
        })),
        productNames,
      }),
    );
  }

  @Get("billing")
  async billing(@Headers("authorization") auth?: string) {
    const { accountId } = await this.context(auth, undefined, {
      allowSuspended: true,
    });
    const [subscriptions, payments] = await Promise.all([
      this.db.subscription.findMany({
        where: { accountId },
        include: {
          planVersion: {
            include: {
              plan: {
                select: {
                  code: true,
                  name: true,
                  kind: true,
                  productScope: true,
                },
              },
            },
          },
        },
        orderBy: { createdAt: "desc" },
      }),
      this.db.payment.findMany({
        where: { accountId },
        include: {
          planVersion: {
            include: {
              plan: { select: { name: true } },
            },
          },
        },
        orderBy: { createdAt: "desc" },
        take: 50,
      }),
    ]);
    const scopeCodes: string[] = [];
    for (const s of subscriptions) {
      scopeCodes.push(...s.planVersion.plan.productScope);
    }
    const productNames = await this.loadProductNames(scopeCodes);
    return meBillingSchema.parse(
      json({
        subscriptions: subscriptions.map((s) => ({
          id: s.id,
          source: s.source,
          status: s.status,
          planCode: s.planVersion.plan.code,
          planName: s.planVersion.plan.name,
          planKind: s.planVersion.plan.kind,
          productScope: s.planVersion.plan.productScope,
          currentPeriodStart: s.currentPeriodStart,
          currentPeriodEnd: s.currentPeriodEnd,
          trialEndsAt: s.trialEndsAt,
          cancelAtPeriodEnd: s.cancelAtPeriodEnd,
          endedAt: s.endedAt,
        })),
        payments: payments.map((p) => ({
          id: p.id,
          kind: p.kind,
          status: p.status,
          source: p.source,
          amountMicros: p.grossMicros,
          currency: p.currency,
          paidAt: p.occurredAt,
          createdAt: p.createdAt,
          planName: p.planVersion?.plan.name ?? null,
        })),
        productNames,
      }),
    );
  }

  @Get("catalog")
  async catalog(
    @Query("productId") productIdQuery?: string,
    @Query("productCode") productCodeQuery?: string,
    @Query("source") source?: string,
    @Query("region") region?: string,
    @Query("currency") currency?: string,
    @Headers("authorization") auth?: string,
  ) {
    const { accountId, productId } = await this.context(auth, productIdQuery, {
      productCodeQuery,
    });
    await this.wallets.ensureDefaultPlanGrantForAccount?.(accountId, productId);
    return this.catalogService.getMeCatalog(accountId, productId, {
      source,
      region,
      currency,
    });
  }

  @Get("usage")
  async usage(
    @Query("productId") productIdQuery?: string,
    @Query("before") before?: string,
    @Headers("authorization") auth?: string,
  ) {
    const { accountId, productId } = await this.context(auth, productIdQuery);
    let cursor: string | undefined;
    if (before !== undefined) {
      const parsed = z.uuid().safeParse(before);
      if (!parsed.success)
        throw new BadRequestException({ code: "INVALID_REQUEST" });
      cursor = parsed.data;
    }
    return usageSchema.parse(
      json(await this.wallets.usage(accountId, productId, cursor)),
    );
  }

  @Get("usage/daily")
  async dailyUsage(
    @Query("productId") productIdQuery?: string,
    @Query("productCode") productCodeQuery?: string,
    @Query("days") daysQuery?: string,
    @Headers("authorization") auth?: string,
  ) {
    const { accountId, productId } = await this.context(auth, productIdQuery, {
      productCodeQuery,
    });
    let days = 30;
    if (daysQuery !== undefined) {
      const parsed = z.coerce
        .number()
        .int()
        .min(1)
        .max(90)
        .safeParse(daysQuery);
      if (!parsed.success)
        throw new BadRequestException({ code: "INVALID_REQUEST" });
      days = parsed.data;
    }
    return dailyUsageSchema.parse(
      json(await this.wallets.dailyUsage(accountId, productId, days)),
    );
  }

  @Get("provider-credentials")
  async listProviderCredentials(
    @Query("productId") productIdQuery?: string,
    @Headers("authorization") auth?: string,
  ) {
    const { accountId, productId } = await this.context(auth, productIdQuery);
    return z
      .array(accountProviderCredentialSummarySchema)
      .parse(
        json(
          await this.requireCredentialsService().listAccountCredentials(
            accountId,
            productId,
          ),
        ),
      );
  }

  @Post("provider-credentials")
  async upsertProviderCredential(
    @Query("productId") productIdQuery: string | undefined,
    @Body() body: unknown,
    @Headers("authorization") auth?: string,
  ) {
    const { accountId, productId } = await this.context(auth, productIdQuery);
    const parsed = z
      .object({
        provider: z.string().trim().min(1).max(64),
        apiKey: z.string().trim().min(1).max(4096),
        config: providerCredentialConfigSchema.nullable().optional(),
        status: providerCredentialStatusSchema.optional(),
        validate: z.boolean().optional(),
      })
      .strict()
      .safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    return accountProviderCredentialSummarySchema.parse(
      json(
        await this.requireCredentialsService().upsertAccountCredential(
          accountId,
          productId,
          parsed.data,
        ),
      ),
    );
  }

  @Post("provider-credentials/:provider/test")
  async testProviderCredential(
    @Param("provider") provider: string,
    @Query("productId") productIdQuery?: string,
    @Headers("authorization") auth?: string,
  ) {
    const { accountId, productId } = await this.context(auth, productIdQuery);
    return json(
      await this.requireCredentialsService().testAccountCredential(
        accountId,
        productId,
        provider,
      ),
    );
  }

  @Post("provider-credentials/:provider/delete")
  async deleteProviderCredential(
    @Param("provider") provider: string,
    @Query("productId") productIdQuery?: string,
    @Headers("authorization") auth?: string,
  ) {
    const { accountId, productId } = await this.context(auth, productIdQuery);
    return json(
      await this.requireCredentialsService().deleteAccountCredential(
        accountId,
        productId,
        provider,
      ),
    );
  }
}
