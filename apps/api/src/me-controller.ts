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

  private async resolveDefaultProductId(
    productIdQuery: string | undefined,
    clientId: string | undefined,
  ): Promise<string> {
    if (productIdQuery) {
      const parsed = z.uuid().safeParse(productIdQuery);
      if (!parsed.success) {
        throw new BadRequestException({ code: "INVALID_REQUEST" });
      }
      return parsed.data;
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
    options?: { allowSuspended?: boolean; idToken?: string },
  ): Promise<{ accountId: string; productId: string }> {
    const allowSuspended = options?.allowSuspended === true;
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
      return {
        accountId: z.uuid().parse(process.env.DEV_ACCOUNT_ID),
        productId: this.resolveProductId(productIdQuery, defaultProductId),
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
  ) {
    const { accountId, productId } = await this.context(auth, productIdQuery, {
      allowSuspended: true,
      idToken,
    });
    const acc = await this.db.billingAccount.findUnique({
      where: { id: accountId },
      include: {
        owner: { select: { displayName: true } },
        wallets: {
          include: {
            product: { select: { id: true, code: true, name: true } },
          },
          orderBy: { product: { code: "asc" } },
        },
      },
    });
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
        products: acc.wallets.map((w) => ({
          productId: w.product.id,
          productCode: w.product.code,
          productName: w.product.name,
          balanceMilli: w.balanceMilli,
          heldMilli: w.heldMilli,
          debtMilli: w.debtMilli,
        })),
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
      const existing = await tx.billingAccount.findUnique({
        where: { id: accountId },
      });
      if (!existing) throw new NotFoundException({ code: "ACCOUNT_NOT_FOUND" });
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
    @Headers("authorization") auth?: string,
  ) {
    const { accountId, productId } = await this.context(auth, productIdQuery);
    const balance = await this.wallets.balance(accountId, productId);
    const buckets = await this.db.creditBucket.findMany({
      where: {
        accountId,
        productId,
        expiredAt: null,
        remainingMilli: { gt: 0n },
      },
      orderBy: [{ expiresAt: "asc" }, { createdAt: "asc" }],
      take: 50,
    });
    return walletSchema.parse(
      json({
        ...balance,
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
    @Query("before") before?: string,
    @Headers("authorization") auth?: string,
  ) {
    const { accountId, productId } = await this.context(auth, productIdQuery);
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

  @Get("entitlements")
  async entitlements(
    @Query("productId") productIdQuery?: string,
    @Headers("authorization") auth?: string,
  ) {
    const { accountId, productId } = await this.context(auth, productIdQuery);
    const now = new Date();
    const [entitlements, grants] = await Promise.all([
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
          plan: { select: { code: true, name: true } },
          planVersion: {
            select: { plan: { select: { code: true, name: true } } },
          },
        },
        orderBy: { createdAt: "desc" },
      }),
    ]);
    return meEntitlementsSchema.parse(
      json({
        entitlements,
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

  @Get("catalog")
  async catalog(
    @Query("productId") productIdQuery?: string,
    @Query("source") source?: string,
    @Query("region") region?: string,
    @Query("currency") currency?: string,
    @Headers("authorization") auth?: string,
  ) {
    const { accountId, productId } = await this.context(auth, productIdQuery);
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
    @Query("days") daysQuery?: string,
    @Headers("authorization") auth?: string,
  ) {
    const { accountId, productId } = await this.context(auth, productIdQuery);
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
