import { usageItemsSchema } from "@billing/contracts";
import { pricingDimensionsSchema } from "@billing/contracts";
import { legacyModelCapabilities } from "@billing/contracts";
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
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import { createHash } from "node:crypto";
import {
  byokAuthorizeResponseSchema,
  byokUsageResponseSchema,
  gatewayCatalogSchema,
  resolvedAccountCredentialSchema,
  resolvedProductCredentialsSchema,
  verifyPrefixedApiKeyFormat,
} from "@billing/contracts";
import { z } from "zod";
import { Database } from "./database.js";
import { IdentityResolverService } from "./identity-resolver.js";
import { InternalServiceAuth } from "./internal-auth.js";
import { json } from "./json.js";
import { meteredUsageSchema, metersSchema } from "./metering.js";
import { readUserOidcConfig } from "./oidc.js";
import { ProviderCredentialsService } from "./provider-credentials.js";
import { WalletService } from "./wallet.js";

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new BadRequestException({ code: "INVALID_REQUEST" });
  }
  return result.data;
}

const resolveIdentitySchema = z
  .object({
    issuer: z.string().trim().min(1).max(500),
    subject: z.string().trim().min(1).max(500),
    email: z.string().trim().email().max(320).optional(),
    emailVerified: z.boolean().optional(),
    displayName: z.string().trim().min(1).max(120).optional(),
    accessToken: z.string().min(1).optional(),
    productId: z.uuid().optional(),
    productCode: z.string().trim().min(1).max(120).optional(),
  })
  .strict();

const resolveApiKeySchema = z
  .object({
    apiKey: z.string().trim().min(1).max(500),
    requiredScopes: z.array(z.string().trim().min(1)).optional(),
  })
  .strict();

@Controller("internal")
export class InternalController {
  constructor(
    @Inject(InternalServiceAuth)
    private readonly internalAuth: InternalServiceAuth,
    @Inject(Database) private readonly db: Database,
    @Inject(WalletService) private readonly wallets: WalletService,
    @Inject(IdentityResolverService)
    private readonly identityResolver: IdentityResolverService,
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

  private idempotencyKey(value: unknown): string {
    return parse(z.string().min(1).max(200), value);
  }

  @Post("identities/resolve")
  async resolveIdentity(
    @Headers("authorization") auth: string | undefined,
    @Body() body: unknown,
  ) {
    this.internalAuth.authorize(auth);
    const input = parse(resolveIdentitySchema, body);

    let productId = input.productId;
    if (!productId && input.productCode) {
      const product = await this.db.product.findUnique({
        where: { code: input.productCode },
        select: { id: true, status: true },
      });
      if (!product || product.status !== "active") {
        throw new NotFoundException({ code: "PRODUCT_NOT_FOUND" });
      }
      productId = product.id;
    }

    const userOidcConfig = readUserOidcConfig();
    const oidcConfig =
      userOidcConfig && userOidcConfig.issuer === input.issuer
        ? userOidcConfig
        : undefined;

    const resolved = await this.identityResolver.resolveOrCreate({
      issuer: input.issuer,
      subject: input.subject,
      email: input.email,
      emailVerified: input.emailVerified,
      displayName: input.displayName,
      accessToken: input.accessToken,
      oidcConfig,
      productId,
      requireActive: false,
    });

    return {
      identityId: resolved.identityId,
      accountId: resolved.accountId,
      status: resolved.status,
      emailVerified: resolved.emailVerifiedAt !== null,
    };
  }

  @Post("products/resolve-api-key")
  async resolveProductApiKey(
    @Headers("authorization") auth: string | undefined,
    @Body() body: unknown,
  ) {
    this.internalAuth.authorize(auth);
    const input = parse(resolveApiKeySchema, body);
    if (!verifyPrefixedApiKeyFormat(input.apiKey, "product").valid) {
      throw new UnauthorizedException({ code: "INVALID_API_KEY" });
    }
    const keyHash = createHash("sha256").update(input.apiKey).digest("hex");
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
    ) {
      throw new UnauthorizedException({ code: "INVALID_API_KEY" });
    }
    if (
      input.requiredScopes &&
      input.requiredScopes.length > 0 &&
      !input.requiredScopes.some((s) => key.scopes.includes(s))
    ) {
      throw new ForbiddenException({ code: "INSUFFICIENT_SCOPE" });
    }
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
    return {
      productId: key.productId,
      productCode: key.product.code,
      scopes: key.scopes,
    };
  }

  @Get("products/by-code/:code")
  async productByCode(
    @Headers("authorization") auth: string | undefined,
    @Param("code") code: string,
  ) {
    this.internalAuth.authorize(auth);
    const parsedCode = parse(z.string().trim().min(1).max(120), code);
    const product = await this.db.product.findUnique({
      where: { code: parsedCode },
      select: { id: true, code: true, name: true, status: true },
    });
    if (!product) {
      throw new NotFoundException({ code: "PRODUCT_NOT_FOUND" });
    }
    return {
      productId: product.id,
      code: product.code,
      name: product.name,
      status: product.status,
    };
  }

  @Get("products/:productId/catalog/models")
  async catalogModels(
    @Headers("authorization") auth: string | undefined,
    @Param("productId") productIdParam: string,
  ) {
    this.internalAuth.authorize(auth);
    const productId = parse(z.uuid(), productIdParam);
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
        ...legacyModelCapabilities(aiModel.capabilities),
        capabilities: aiModel.capabilities,
      })),
      features: features.map((feature) => ({
        id: feature.id,
        key: feature.key,
        defaultModelId: feature.defaultModelId,
      })),
    });
  }

  @Post("products/:productId/metering/chat-receipt")
  async chatReceipt(
    @Headers("authorization") auth: string | undefined,
    @Param("productId") product: string,
    @Body() body: unknown,
  ) {
    this.internalAuth.authorize(auth);
    const productId = parse(z.uuid(), product);
    const { accountId, requestKey } = parse(
      z
        .object({ accountId: z.uuid(), requestKey: z.string().max(200) })
        .strict(),
      body,
    );
    const hold = await this.db.creditHold.findFirst({
      where: { productId, accountId, idempotencyKey: requestKey },
      select: { status: true, committedMilli: true },
    });
    if (hold?.status === "open") return { state: "pending" };
    if (hold?.status === "committed") {
      return {
        state: "charged",
        chargedMilli: String(hold.committedMilli ?? 0n),
      };
    }
    return { state: "released" };
  }

  @Get("products/:productId/entitlements/:accountId")
  async entitlements(
    @Headers("authorization") auth: string | undefined,
    @Param("productId") productIdParam: string,
    @Param("accountId") accountIdParam: string,
  ) {
    this.internalAuth.authorize(auth);
    const productId = parse(z.uuid(), productIdParam);
    const accountId = parse(z.uuid(), accountIdParam);
    return {
      entitlements: await this.wallets.entitlements(accountId, productId),
    };
  }

  @Get("products/:productId/credentials")
  async productCredentials(
    @Headers("authorization") auth: string | undefined,
    @Param("productId") productIdParam: string,
  ) {
    this.internalAuth.authorize(auth);
    const productId = parse(z.uuid(), productIdParam);
    return resolvedProductCredentialsSchema.parse(
      await this.requireCredentialsService().resolveProductCredentials(
        productId,
      ),
    );
  }

  @Get("products/:productId/credentials/accounts/:accountId/:provider")
  async accountCredential(
    @Headers("authorization") auth: string | undefined,
    @Param("productId") productIdParam: string,
    @Param("accountId") accountIdParam: string,
    @Param("provider") provider: string,
  ) {
    this.internalAuth.authorize(auth);
    return resolvedAccountCredentialSchema.parse(
      await this.requireCredentialsService().resolveAccountCredential(
        parse(z.uuid(), accountIdParam),
        parse(z.uuid(), productIdParam),
        parse(z.string().trim().min(1).max(64), provider),
      ),
    );
  }

  @Post("products/:productId/metering/reserve")
  async reserveMetered(
    @Headers("authorization") auth: string | undefined,
    @Headers("idempotency-key") key: string | undefined,
    @Param("productId") productIdParam: string,
    @Body() body: unknown,
  ) {
    this.internalAuth.authorize(auth);
    const productId = parse(z.uuid(), productIdParam);
    return json(
      await this.wallets.reserveMetered(
        productId,
        this.idempotencyKey(key),
        parse(
          z
            .object({
              accountId: z.uuid(),
              featureId: z.uuid(),
              modelId: z.uuid().optional(),
              actorId: z.uuid().optional(),
              meters: metersSchema,
              allowPurchasedCredits: z.boolean().optional(),
              dimensions: pricingDimensionsSchema.optional(),
              items: usageItemsSchema.optional(),
            })
            .strict()
            .refine(
              (usage) => !usage.items || Object.keys(usage.meters).length === 0,
            ),
          body,
        ),
      ),
    );
  }

  @Post("products/:productId/metering/:holdId/commit")
  async commitMetered(
    @Headers("authorization") auth: string | undefined,
    @Param("productId") productIdParam: string,
    @Param("holdId") holdId: string,
    @Body() body: unknown,
  ) {
    this.internalAuth.authorize(auth);
    const productId = parse(z.uuid(), productIdParam);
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

  @Post("products/:productId/metering/:holdId/discrepancy")
  async discrepancy(
    @Headers("authorization") auth: string | undefined,
    @Param("productId") productIdParam: string,
    @Param("holdId") holdId: string,
    @Body() body: unknown,
  ) {
    this.internalAuth.authorize(auth);
    const productId = parse(z.uuid(), productIdParam);
    const input = parse(
      z
        .object({
          reason: z.enum([
            "provider_outcome_unknown",
            "client_disconnected",
            "delivery_delayed",
          ]),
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

  @Post("products/:productId/metering/byok-authorize")
  async authorizeByok(
    @Headers("authorization") auth: string | undefined,
    @Param("productId") productIdParam: string,
    @Body() body: unknown,
  ) {
    this.internalAuth.authorize(auth);
    const productId = parse(z.uuid(), productIdParam);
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

  @Post("products/:productId/metering/byok-usage")
  async recordByokUsage(
    @Headers("authorization") auth: string | undefined,
    @Headers("idempotency-key") key: string | undefined,
    @Param("productId") productIdParam: string,
    @Body() body: unknown,
  ) {
    this.internalAuth.authorize(auth);
    const productId = parse(z.uuid(), productIdParam);
    const input = parse(
      z
        .object({
          accountId: z.uuid(),
          featureId: z.uuid(),
          modelId: z.uuid().optional(),
          actorId: z.uuid().optional(),
          meters: metersSchema,
          dimensions: pricingDimensionsSchema.optional(),
          items: usageItemsSchema.optional(),
          rawUsage: z.record(z.string(), z.unknown()).optional(),
          status: z.enum(["ok", "partial", "error"]).default("ok"),
        })
        .strict()
        .refine(
          (usage) => !usage.items || Object.keys(usage.meters).length === 0,
        ),
      body,
    );
    return byokUsageResponseSchema.parse(
      await this.wallets.recordByokUsage(
        productId,
        this.idempotencyKey(key),
        input,
      ),
    );
  }

  @Post("products/:productId/holds/:holdId/extend")
  async extendHold(
    @Headers("authorization") auth: string | undefined,
    @Param("productId") productIdParam: string,
    @Param("holdId") holdId: string,
    @Body() body?: unknown,
  ) {
    this.internalAuth.authorize(auth);
    const productId = parse(z.uuid(), productIdParam);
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

  @Post("products/:productId/holds/:holdId/release")
  async releaseHold(
    @Headers("authorization") auth: string | undefined,
    @Param("productId") productIdParam: string,
    @Param("holdId") holdId: string,
  ) {
    this.internalAuth.authorize(auth);
    const productId = parse(z.uuid(), productIdParam);
    return json(
      await this.wallets.close(productId, parse(z.uuid(), holdId), "release"),
    );
  }
}
