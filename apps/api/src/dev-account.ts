import { json } from "./json.js";
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Optional,
  Param,
  Post,
  Query,
  ServiceUnavailableException,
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

@Controller("me")
export class DevAccountController {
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

  private context() {
    if (
      process.env.NODE_ENV === "production" ||
      process.env.DEV_ACCOUNT_ENABLED !== "true"
    )
      throw new NotFoundException();
    return {
      accountId: z.uuid().parse(process.env.DEV_ACCOUNT_ID),
      productId: z.uuid().parse(process.env.DEV_PRODUCT_ID),
    };
  }

  private resolveProductId(productId: string | undefined, fallback: string) {
    if (!productId) return fallback;
    const parsed = z.uuid().safeParse(productId);
    if (!parsed.success)
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    return parsed.data;
  }

  @Get()
  async account() {
    const { accountId, productId } = this.context();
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
  async updateProfile(@Body() body: unknown) {
    const { accountId } = this.context();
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
    return this.account();
  }

  @Get("wallet")
  async wallet(@Query("productId") productIdQuery?: string) {
    const { accountId, productId: defaultProductId } = this.context();
    const productId = this.resolveProductId(productIdQuery, defaultProductId);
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
  ) {
    const { accountId, productId: defaultProductId } = this.context();
    const productId = this.resolveProductId(productIdQuery, defaultProductId);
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
  async entitlements(@Query("productId") productIdQuery?: string) {
    const { accountId, productId: defaultProductId } = this.context();
    const productId = this.resolveProductId(productIdQuery, defaultProductId);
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

  @Get("usage")
  async usage(
    @Query("productId") productIdQuery?: string,
    @Query("before") before?: string,
  ) {
    const { accountId, productId: defaultProductId } = this.context();
    const productId = this.resolveProductId(productIdQuery, defaultProductId);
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
  ) {
    const { accountId, productId: defaultProductId } = this.context();
    const productId = this.resolveProductId(productIdQuery, defaultProductId);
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
  async listProviderCredentials(@Query("productId") productIdQuery?: string) {
    const { accountId, productId: defaultProductId } = this.context();
    const productId = this.resolveProductId(productIdQuery, defaultProductId);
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
  ) {
    const { accountId, productId: defaultProductId } = this.context();
    const productId = this.resolveProductId(productIdQuery, defaultProductId);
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
  ) {
    const { accountId, productId: defaultProductId } = this.context();
    const productId = this.resolveProductId(productIdQuery, defaultProductId);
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
  ) {
    const { accountId, productId: defaultProductId } = this.context();
    const productId = this.resolveProductId(productIdQuery, defaultProductId);
    return json(
      await this.requireCredentialsService().deleteAccountCredential(
        accountId,
        productId,
        provider,
      ),
    );
  }
}
