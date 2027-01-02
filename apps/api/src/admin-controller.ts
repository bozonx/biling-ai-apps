import { isDeepStrictEqual } from "node:util";
import {
  deleteBillingAccount,
  requireWritableAccount,
} from "./account-deletion.js";
import { validateModelPrice } from "./metering.js";
import { meterNameSchema, modelPriceTierSchema } from "@billing/contracts";
import {
  legacyModelCapabilities,
  legacyModelCapabilitiesSchema,
  modelCapabilitiesSchema,
  type AiModelKind,
} from "@billing/contracts";
import { Prisma } from "./generated/prisma/client.js";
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
  Optional,
  ServiceUnavailableException,
} from "@nestjs/common";
import { z } from "zod";
import {
  aiModelKindSchema,
  aiModelStatusSchema,
  formatPrefixedApiKey,
  pricingSyncApplyRequestSchema,
  pricingSyncPreviewRequestSchema,
  productApiKeyScopeSchema,
  productWebhookEventSchema,
  providerCredentialConfigSchema,
  providerCredentialStatusSchema,
} from "@billing/contracts";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Database } from "./database.js";
import { StaffAccess } from "./staff.js";
import { ProviderCredentialsService } from "./provider-credentials.js";
import {
  ApiKeyInvalidationPublisher,
  type ApiKeyInvalidationPayload,
} from "./api-key-invalidation.js";
import {
  CredentialsCryptoError,
  encryptSecret,
  makeKeyHint,
} from "./crypto.js";
import { validateWebhookUrl, WebhookUrlError } from "./webhook-ssrf.js";
import {
  generateWebhookSecret,
  WEBHOOK_SECRET_ROTATION_GRACE_MS,
  webhookAad,
  WebhookOutboxService,
} from "./webhooks.js";
import { json } from "./json.js";
import {
  buildAuditAfterSummary,
  buildCatalogAuditSnapshot,
  enrichAuditLogs,
  inferAuditTargetType,
} from "./admin-audit-helpers.js";
import { PricingSyncService } from "./pricing-sync.js";
function toRecord(value: unknown) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

const id = z.uuid();
const productCredentialTestSchema = z
  .object({
    apiKey: z.string().trim().min(1).max(4096).optional(),
    config: providerCredentialConfigSchema.nullable().optional(),
  })
  .strict();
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
const providerName = z
  .string()
  .trim()
  .toLowerCase()
  .min(1)
  .max(120)
  .regex(/^[a-z0-9][a-z0-9_-]*$/);
function parseModelCapabilities(
  kind: AiModelKind,
  input: { capabilities?: Record<string, unknown> } & object,
  previous: unknown = {},
) {
  const result = modelCapabilitiesSchema(kind).safeParse({
    ...(input.capabilities
      ? legacyModelCapabilitiesSchema.parse(previous)
      : (previous as object)),
    ...input.capabilities,
    ...legacyModelCapabilitiesSchema.parse(input),
  });
  if (!result.success)
    throw new BadRequestException({ code: "INVALID_REQUEST" });
  return result.data;
}

const modelPriceItemSchema = z.object({
  meter: meterNameSchema,
  unitNanos: z.string().regex(/^(0|[1-9][0-9]{0,18})$/),
  per: amount,
  minBillableUnits: amount.optional(),
  billingIncrement: amount.optional(),
  tier: modelPriceTierSchema.nullable().optional(),
});
const quotaOverPolicySchema = z.object({
  mode: z.enum(["deny", "read_only"]),
  graceDays: z.number().int().min(0).max(3650).default(0),
  retentionEvent: productWebhookEventSchema.optional(),
});
const actionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("aiModel"),
    provider: providerName,
    model: name,
    variant: name,
    kind: aiModelKindSchema,
    status: aiModelStatusSchema.optional(),
    displayName: z.string().trim().max(120).nullable().optional(),
    ...legacyModelCapabilitiesSchema.shape,
    capabilities: z.record(z.string(), z.unknown()).optional(),
  }),
  z.object({
    action: z.literal("productAiModel"),
    productId: id,
    modelId: id,
    isActive: z.boolean().optional(),
    requires: z.record(z.string(), z.unknown()).optional(),
  }),
  z.object({
    action: z.literal("productAiModelsBatch"),
    productId: id,
    modelIds: z.array(id).min(1).max(200),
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
    action: z.literal("updateMarkup"),
    id,
    tiers: tiersSchema.optional(),
    minChargeMilli: z
      .string()
      .regex(/^(0|[1-9][0-9]{0,18})$/)
      .optional(),
    effectiveFrom: z.iso.datetime().optional(),
  }),
  z.object({
    action: z.literal("limitPolicy"),
    productId: id,
    window: limitRule.shape.window,
    meter: limitRule.shape.meter,
    max: limitRule.shape.max,
    isActive: z.boolean().default(true),
  }),
  z.object({
    action: z.literal("updateLimitPolicy"),
    expectedLifecycleValue: z.boolean().optional(),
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
    deprecated: z.boolean().optional(),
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
    target: z.enum(["version", "rate", "modelPrice", "markup", "price"]),
    id,
    effectiveFrom: z.iso.datetime().optional(),
  }),
  z.object({ action: z.literal("revokeVersion"), id }),

  z.object({
    action: z.literal("modelPrice"),
    modelId: id,
    version: z.number().int().positive(),
    effectiveFrom: z.iso.datetime(),
    items: z.array(modelPriceItemSchema).min(1),
  }),
  z.object({
    action: z.literal("updateModelPrice"),
    id,
    effectiveFrom: z.iso.datetime().optional(),
    items: z.array(modelPriceItemSchema).min(1).optional(),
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
    defaultModelId: id.nullable().optional(),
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
    overPolicy: quotaOverPolicySchema.default({ mode: "deny", graceDays: 0 }),
  }),
  z.object({
    action: z.literal("webhookEndpoint"),
    productId: id,
    url: z.string().url().max(500),
    events: z.array(productWebhookEventSchema).min(1),
  }),
  z.object({
    action: z.literal("rate"),
    productId: id,
    version: z.number().int().positive().optional(),
    creditValueMicros: amount,
  }),
  z.object({
    action: z.literal("plan"),
    code: name,
    name,
    productScope: z.array(name).min(1),
    kind: z.enum(["base", "addon", "bundle"]),
    visibility: z.enum(["public", "unlisted", "archived"]).default("public"),
    sortOrder: z.number().int().min(0).default(0),
    display: z.record(z.string(), z.unknown()).optional(),
  }),
  z.object({
    action: z.literal("version"),
    planId: id,
    version: z.number().int().positive(),
    creditGrants: z.record(z.string(), amount).default({}),
    trialCreditGrants: z.record(z.string(), amount).default({}),
    quotas: z.record(z.string(), z.record(z.string(), amount)).default({}),
    limits: z.record(z.string(), z.array(limitRule)).default({}),
    entitlements: z
      .record(
        z.string(),
        z.record(z.string(), z.union([z.boolean(), z.number(), z.string()])),
      )
      .default({}),
    rules: z.record(z.string(), z.unknown()).default({}),
    requiresBasePlanId: id.nullable().optional(),
    creditGrantInterval: z.enum(["day", "week", "month", "year"]),
    creditGrantIntervalCount: z.number().int().min(1).max(120),
  }),
  z.object({
    action: z.literal("updateVersion"),
    id,
    creditGrants: z.record(z.string(), amount).optional(),
    trialCreditGrants: z.record(z.string(), amount).optional(),
    quotas: z.record(z.string(), z.record(z.string(), amount)).optional(),
    limits: z.record(z.string(), z.array(limitRule)).optional(),
    entitlements: z
      .record(
        z.string(),
        z.record(z.string(), z.union([z.boolean(), z.number(), z.string()])),
      )
      .optional(),
    rules: z.record(z.string(), z.unknown()).optional(),
    requiresBasePlanId: id.nullable().optional(),
    creditGrantInterval: z.enum(["day", "week", "month", "year"]).optional(),
    creditGrantIntervalCount: z.number().int().min(1).max(120).optional(),
  }),
  z.object({
    action: z.literal("offer"),
    planVersionId: id,
    source: z.enum(["paddle", "polar", "revenuecat", "manual"]),
    interval: z.enum(["day", "week", "month", "year"]),
    intervalCount: z.number().int().min(1).max(120).default(1),
    trialDays: z.number().int().min(0).max(365).default(0),
    externalPriceId: z.string().trim().min(1).max(200).nullable().optional(),
    amountMicros: z
      .string()
      .regex(/^(0|[1-9][0-9]{0,18})$/)
      .refine((value) => BigInt(value) <= 9223372036854775807n),
    currency: z
      .string()
      .trim()
      .length(3)
      .transform((value) => value.toUpperCase()),
    region: z.string().trim().min(1).max(32).nullable().optional(),
    isActive: z.boolean().default(true),
  }),
  z.object({
    action: z.literal("updateOffer"),
    expectedLifecycleValue: z.boolean().optional(),
    id,
    source: z.enum(["paddle", "polar", "revenuecat", "manual"]).optional(),
    interval: z.enum(["day", "week", "month", "year"]).optional(),
    intervalCount: z.number().int().min(1).max(120).optional(),
    trialDays: z.number().int().min(0).max(365).optional(),
    externalPriceId: z.string().trim().min(1).max(200).nullable().optional(),
    amountMicros: z
      .string()
      .regex(/^(0|[1-9][0-9]{0,18})$/)
      .refine((value) => BigInt(value) <= 9223372036854775807n)
      .optional(),
    currency: z
      .string()
      .trim()
      .length(3)
      .transform((value) => value.toUpperCase())
      .optional(),
    region: z.string().trim().min(1).max(32).nullable().optional(),
    isActive: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("creditPackOffer"),
    creditPackId: id,
    source: z.enum(["paddle", "polar", "revenuecat", "manual"]),
    externalPriceId: z.string().trim().min(1).max(200).nullable().optional(),
    amountMicros: z
      .string()
      .regex(/^(0|[1-9][0-9]{0,18})$/)
      .refine((value) => BigInt(value) <= 9223372036854775807n),
    currency: z
      .string()
      .trim()
      .length(3)
      .transform((value) => value.toUpperCase()),
    region: z.string().trim().min(1).max(32).nullable().optional(),
    isActive: z.boolean().default(true),
  }),
  z.object({
    action: z.literal("updateCreditPackOffer"),
    expectedLifecycleValue: z.boolean().optional(),
    id,
    externalPriceId: z.string().trim().min(1).max(200).nullable().optional(),
    amountMicros: z
      .string()
      .regex(/^(0|[1-9][0-9]{0,18})$/)
      .refine((value) => BigInt(value) <= 9223372036854775807n)
      .optional(),
    currency: z
      .string()
      .trim()
      .length(3)
      .transform((value) => value.toUpperCase())
      .optional(),
    region: z.string().trim().min(1).max(32).nullable().optional(),
    isActive: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("key"),
    productId: id,
    name,
    scopes: z.array(productApiKeyScopeSchema).min(1),
    expiresAt: z.iso.datetime().nullable().optional(),
  }),
  z.object({ action: z.literal("revokeKey"), id }),
  z.object({
    action: z.literal("updateProduct"),
    expectedLifecycleValue: z.enum(["active", "disabled"]).optional(),
    id,
    name: name.optional(),
    status: z.enum(["active", "disabled"]).optional(),
    lateCommitWindowSec: z.number().int().min(0).optional(),
    settings: z.record(z.string(), z.unknown()).optional(),
    display: z.record(z.string(), z.unknown()).optional(),
  }),
  z.object({
    action: z.literal("updatePlan"),
    expectedLifecycleValue: z
      .enum(["public", "unlisted", "archived"])
      .optional(),
    id,
    name: name.optional(),
    kind: z.enum(["base", "addon", "bundle"]).optional(),
    productScope: z.array(name).min(1).optional(),
    visibility: z.enum(["public", "unlisted", "archived"]).optional(),
    sortOrder: z.number().int().min(0).optional(),
    display: z.record(z.string(), z.unknown()).optional(),
  }),
  z.object({
    action: z.literal("updateFeature"),
    expectedLifecycleValue: z.enum(["active", "disabled"]).optional(),
    id,
    pricing: z.enum(["fixed", "metered"]).optional(),
    status: z.enum(["active", "disabled"]).optional(),
    requires: z.record(z.string(), z.unknown()).optional(),
    defaultModelId: id.nullable().optional(),
    defaultHoldTtlSec: z.number().int().min(1).optional(),
    display: z.record(z.string(), z.unknown()).optional(),
  }),
  z.object({
    action: z.literal("updateCreditPack"),
    expectedLifecycleValue: z
      .enum(["public", "unlisted", "archived"])
      .optional(),
    id,
    creditsMilli: amount.optional(),
    validityDays: z.number().int().min(1).optional(),
    visibility: z.enum(["public", "unlisted", "archived"]).optional(),
    display: z.record(z.string(), z.unknown()).optional(),
  }),
  z.object({
    action: z.literal("updateQuotaKey"),
    id,
    deprecated: z.boolean().optional(),
    overPolicy: quotaOverPolicySchema.optional(),
  }),
  z.object({
    action: z.literal("updateWebhookEndpoint"),
    expectedLifecycleValue: z.enum(["active", "disabled"]).optional(),
    id,
    url: z.string().url().max(500).optional(),
    events: z.array(productWebhookEventSchema).min(1).optional(),
    status: z.enum(["active", "disabled"]).optional(),
  }),
  z.object({
    action: z.literal("updateAiModel"),
    expectedLifecycleValue: aiModelStatusSchema.optional(),
    id,
    provider: providerName.optional(),
    model: name.optional(),
    variant: name.optional(),
    kind: aiModelKindSchema.optional(),
    status: aiModelStatusSchema.optional(),
    displayName: z.string().trim().max(120).nullable().optional(),
    ...legacyModelCapabilitiesSchema.shape,
    capabilities: z.record(z.string(), z.unknown()).optional(),
  }),
  z.object({
    action: z.literal("updateProductAiModel"),
    productId: id,
    modelId: id,
    isActive: z.boolean().optional(),
    requires: z.record(z.string(), z.unknown()).optional(),
  }),
  z.object({
    action: z.literal("updateKey"),
    id,
    name: name.optional(),
    scopes: z.array(productApiKeyScopeSchema).min(1).optional(),
    expiresAt: z.iso.datetime().nullable().optional(),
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
      "aiModel",
      "productAiModel",
      "price",
      "rate",
      "markup",
      "modelPrice",
      "version",
      "offer",
      "creditPackOffer",
      "limitPolicy",
      "entitlementKey",
      "creditPack",
      "webhookEndpoint",
    ]),
    id: id.optional(),
    productId: id.optional(),
    modelId: id.optional(),
  }),
]);
@Controller("admin")
export class AdminController {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(WalletService) private readonly wallets: WalletService,
    @Inject(StaffAccess) private readonly staff: StaffAccess,
    @Optional()
    @Inject(ProviderCredentialsService)
    private readonly credentials?: ProviderCredentialsService,
    @Optional()
    @Inject(WebhookOutboxService)
    private readonly webhooks?: WebhookOutboxService,
    @Optional()
    @Inject(ApiKeyInvalidationPublisher)
    private readonly apiKeyInvalidation?: ApiKeyInvalidationPublisher,
    @Optional()
    @Inject(PricingSyncService)
    private readonly pricingSync?: PricingSyncService,
  ) {}

  private requirePricingSyncService(): PricingSyncService {
    if (!this.pricingSync) {
      throw new ServiceUnavailableException({
        code: "PRICING_SYNC_SERVICE_UNAVAILABLE",
      });
    }
    return this.pricingSync;
  }

  private requireCredentialsService(): ProviderCredentialsService {
    if (!this.credentials) {
      throw new ServiceUnavailableException({
        code: "CREDENTIALS_SERVICE_UNAVAILABLE",
      });
    }
    return this.credentials;
  }

  private requireWebhooksService(): WebhookOutboxService {
    if (!this.webhooks) {
      throw new ServiceUnavailableException({
        code: "WEBHOOKS_SERVICE_UNAVAILABLE",
      });
    }
    return this.webhooks;
  }

  @Get("me")
  async me(@Headers("authorization") auth?: string) {
    const resolved = await this.staff.resolveStaff(auth);
    const identity = await this.db.identity.findUnique({
      where: { id: resolved.identityId },
      select: {
        displayName: true,
        personalAccount: { select: { email: true } },
      },
    });
    return {
      identityId: resolved.identityId,
      displayName: identity?.displayName ?? null,
      email: identity?.personalAccount?.email ?? null,
      roles: resolved.roles,
      permissions: resolved.permissions,
    };
  }

  @Get("webhooks/deliveries")
  async listWebhookDeliveries(
    @Headers("authorization") auth: string | undefined,
    @Query("productId") productId?: string,
    @Query("endpointId") endpointId?: string,
    @Query("status") status?: string,
    @Query("limit") limitRaw?: string,
  ) {
    await this.staff.authorize(auth, "integrations:read");
    const statusParsed = status
      ? z.enum(["pending", "delivered", "failed", "dead"]).safeParse(status)
      : null;
    if (
      (productId && !id.safeParse(productId).success) ||
      (endpointId && !id.safeParse(endpointId).success) ||
      (statusParsed && !statusParsed.success)
    ) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    const parsedLimit = limitRaw ? Number.parseInt(limitRaw, 10) : 50;
    const take = Number.isFinite(parsedLimit)
      ? Math.min(Math.max(parsedLimit, 1), 200)
      : 50;

    const where: Prisma.OutboxDeliveryWhereInput = {
      ...(endpointId ? { endpointId } : {}),
      ...(statusParsed?.success ? { status: statusParsed.data } : {}),
      ...(productId ? { endpoint: { productId } } : {}),
    };

    const rows = await this.db.outboxDelivery.findMany({
      where,
      take,
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        eventId: true,
        endpointId: true,
        status: true,
        attempts: true,
        nextAttemptAt: true,
        deliveredAt: true,
        lastError: true,
        createdAt: true,
        event: {
          select: {
            id: true,
            type: true,
            productId: true,
            createdAt: true,
          },
        },
        endpoint: {
          select: {
            id: true,
            url: true,
            productId: true,
            status: true,
          },
        },
      },
    });
    return json(rows);
  }

  @Post("webhooks/:id/rotate-secret")
  async rotateWebhookSecret(
    @Headers("authorization") auth: string | undefined,
    @Param("id") endpointId: string,
  ) {
    const actorIdentityId = await this.staff.authorize(
      auth,
      "integrations:write",
    );
    if (!id.safeParse(endpointId).success) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    return json(
      await this.db.$transaction(async (tx) => {
        const endpoint = await tx.productWebhookEndpoint.findUnique({
          where: { id: endpointId },
          select: {
            id: true,
            productId: true,
            secretEncrypted: true,
          },
        });
        if (!endpoint) {
          throw new NotFoundException({ code: "WEBHOOK_ENDPOINT_NOT_FOUND" });
        }
        const secret = generateWebhookSecret();
        let encrypted: { ciphertext: string; keyVersion: number };
        try {
          encrypted = encryptSecret(
            secret,
            webhookAad(endpoint.productId, endpoint.id),
          );
        } catch (error) {
          if (error instanceof CredentialsCryptoError) {
            throw new ServiceUnavailableException({ code: error.code });
          }
          throw error;
        }
        const keyHint = makeKeyHint(secret);
        const previousSecretExpiresAt = new Date(
          Date.now() + WEBHOOK_SECRET_ROTATION_GRACE_MS,
        );
        await tx.productWebhookEndpoint.update({
          where: { id: endpoint.id },
          data: {
            previousSecretEncrypted: endpoint.secretEncrypted,
            previousSecretExpiresAt,
            secretEncrypted: encrypted.ciphertext,
            keyVersion: encrypted.keyVersion,
            keyHint,
          },
        });
        await tx.adminAuditLog.create({
          data: {
            actorIdentityId,
            action: "webhookEndpoint.rotateSecret",
            targetType: "webhookEndpoint",
            targetId: endpoint.id,
            after: {
              productId: endpoint.productId,
              keyHint,
              keyVersion: encrypted.keyVersion,
              previousSecretExpiresAt: previousSecretExpiresAt.toISOString(),
            },
          },
        });
        return {
          id: endpoint.id,
          secret,
          keyHint,
          keyVersion: encrypted.keyVersion,
          previousSecretExpiresAt,
        };
      }),
    );
  }

  @Post("webhooks/:id/test")
  async testWebhookEndpoint(
    @Headers("authorization") auth: string | undefined,
    @Param("id") endpointId: string,
  ) {
    const actorIdentityId = await this.staff.authorize(
      auth,
      "integrations:write",
    );
    if (!id.safeParse(endpointId).success) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    const result =
      await this.requireWebhooksService().enqueueAndDeliverTest(endpointId);
    await this.db.adminAuditLog.create({
      data: {
        actorIdentityId,
        action: "webhookEndpoint.test",
        targetType: "webhookEndpoint",
        targetId: endpointId,
        after: {
          eventId: result.eventId,
          deliveryId: result.deliveryId,
          status: result.status,
        },
      },
    });
    return json(result);
  }

  @Post("webhooks/deliveries/:id/retry")
  async retryWebhookDelivery(
    @Headers("authorization") auth: string | undefined,
    @Param("id") deliveryId: string,
  ) {
    const actorIdentityId = await this.staff.authorize(
      auth,
      "integrations:write",
    );
    if (!id.safeParse(deliveryId).success) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    await this.requireWebhooksService().retryDelivery(deliveryId);
    await this.db.adminAuditLog.create({
      data: {
        actorIdentityId,
        action: "webhookDelivery.retry",
        targetType: "webhookDelivery",
        targetId: deliveryId,
        after: { status: "pending" },
      },
    });
    return json({ id: deliveryId, status: "pending" });
  }

  @Get("products/:productId/provider-credentials")
  async listProductProviderCredentials(
    @Headers("authorization") auth: string | undefined,
    @Param("productId") productId: string,
  ) {
    await this.staff.authorize(auth, "integrations:read");
    if (!id.safeParse(productId).success) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    return json(
      await this.requireCredentialsService().listProductCredentials(productId),
    );
  }

  @Post("products/:productId/provider-credentials")
  async upsertProductProviderCredential(
    @Headers("authorization") auth: string | undefined,
    @Param("productId") productId: string,
    @Body() body: unknown,
  ) {
    const actorIdentityId = await this.staff.authorize(
      auth,
      "integrations:write",
    );
    if (!id.safeParse(productId).success) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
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
    return json(
      await this.requireCredentialsService().upsertProductCredential(
        productId,
        parsed.data,
        actorIdentityId,
      ),
    );
  }

  @Post("products/:productId/provider-credentials/:credId/update")
  async updateProductProviderCredential(
    @Headers("authorization") auth: string | undefined,
    @Param("productId") productId: string,
    @Param("credId") credId: string,
    @Body() body: unknown,
  ) {
    const actorIdentityId = await this.staff.authorize(
      auth,
      "integrations:write",
    );
    if (!id.safeParse(productId).success || !id.safeParse(credId).success) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    const parsed = z
      .object({
        apiKey: z.string().trim().min(1).max(4096).optional(),
        config: providerCredentialConfigSchema.nullable().optional(),
        status: providerCredentialStatusSchema.optional(),
        validate: z.boolean().optional(),
      })
      .strict()
      .safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    return json(
      await this.requireCredentialsService().updateProductCredential(
        productId,
        credId,
        parsed.data,
        actorIdentityId,
      ),
    );
  }

  @Post("products/:productId/provider-credentials/test")
  async testNewProductProviderCredential(
    @Headers("authorization") auth: string | undefined,
    @Param("productId") productId: string,
    @Body() body: unknown,
  ) {
    await this.staff.authorize(auth, "integrations:write");
    const parsed = productCredentialTestSchema
      .extend({
        provider: z.string().trim().min(1).max(64),
        apiKey: productCredentialTestSchema.shape.apiKey.unwrap(),
      })
      .safeParse(body);
    if (!id.safeParse(productId).success || !parsed.success) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    return json(
      await this.requireCredentialsService().testNewProductCredential(
        productId,
        parsed.data,
      ),
    );
  }

  @Post("products/:productId/provider-credentials/:credId/test")
  async testProductProviderCredential(
    @Headers("authorization") auth: string | undefined,
    @Param("productId") productId: string,
    @Param("credId") credId: string,
    @Body() body?: unknown,
  ) {
    await this.staff.authorize(auth, "integrations:write");
    const parsed = productCredentialTestSchema.safeParse(
      body === undefined ? {} : body,
    );
    if (
      !id.safeParse(productId).success ||
      !id.safeParse(credId).success ||
      !parsed.success
    ) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    return json(
      await this.requireCredentialsService().testProductCredential(
        productId,
        credId,
        parsed.data,
      ),
    );
  }

  @Post("products/:productId/provider-credentials/:credId/delete")
  async deleteProductProviderCredential(
    @Headers("authorization") auth: string | undefined,
    @Param("productId") productId: string,
    @Param("credId") credId: string,
  ) {
    const actorIdentityId = await this.staff.authorize(
      auth,
      "integrations:write",
    );
    if (!id.safeParse(productId).success || !id.safeParse(credId).success) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    return json(
      await this.requireCredentialsService().deleteProductCredential(
        productId,
        credId,
        actorIdentityId,
      ),
    );
  }
  @Post("credits")
  async grant(
    @Headers("authorization") auth: string | undefined,
    @Headers("idempotency-key") key: string | undefined,
    @Body() body: unknown,
  ) {
    const actor = await this.staff.authorize(auth, "customers:write");
    const input = z
      .object({
        productId: id,
        accountId: id,
        amountMilli: amount,
        creditRateVersionId: id,
        kind: z.enum(["compensation", "promo"]).optional(),
        reason: z.string().trim().min(1).max(500).nullable().optional(),
        expiresAt: z.iso.datetime().nullable().optional(),
      })
      .safeParse(body);
    if (!input.success || !key || key.length > 200)
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    return json(
      await this.wallets.grant(input.data.productId, key, input.data, actor),
    );
  }
  @Get("margin")
  async margin(
    @Headers("authorization") auth?: string,
    @Query("productId") productId?: string,
    @Query("from") from?: string,
    @Query("to") to?: string,
    @Query("groupBy") groupBy?: string,
  ) {
    await this.staff.authorize(auth, "analytics:read");
    const validProductId =
      productId && productId.trim() !== ""
        ? id.safeParse(productId.trim())
        : null;
    const validFrom =
      from && from.trim() !== ""
        ? z.iso.datetime().safeParse(from.trim())
        : null;
    const validTo =
      to && to.trim() !== "" ? z.iso.datetime().safeParse(to.trim()) : null;
    if (
      (validProductId && !validProductId.success) ||
      (validFrom && !validFrom.success) ||
      (validTo && !validTo.success) ||
      (groupBy !== undefined && (groupBy !== "account" || !validProductId))
    ) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    const where: Prisma.UsageEventWhereInput = {
      ...(validProductId?.success ? { productId: validProductId.data } : {}),
      ...(validFrom?.success || validTo?.success
        ? {
            createdAt: {
              ...(validFrom?.success ? { gte: new Date(validFrom.data) } : {}),
              ...(validTo?.success ? { lte: new Date(validTo.data) } : {}),
            },
          }
        : {}),
    };
    const rows = await this.db.usageEvent.groupBy({
      by:
        groupBy === "account"
          ? ["productId", "accountId", "creditRateVersionId"]
          : [
              "productId",
              "modelId",
              "provider",
              "model",
              "creditRateVersionId",
            ],
      where,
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
    @Query("status") status?: string,
    @Query("reviewFlag") reviewFlag?: string,
    @Query("planVersionId") planVersionId?: string,
  ) {
    await this.staff.authorize(auth, "customers:read");
    const search = q?.trim();
    const isUuid = search ? id.safeParse(search).success : false;
    const validStatus =
      status === "active" || status === "suspended" || status === "deleted"
        ? status
        : undefined;
    const validReviewFlag =
      reviewFlag === "true" ? true : reviewFlag === "false" ? false : undefined;
    const validPlanVersionId =
      planVersionId && id.safeParse(planVersionId).success
        ? planVersionId
        : undefined;
    const andClauses: Prisma.BillingAccountWhereInput[] = [];
    if (validPlanVersionId) {
      andClauses.push({
        OR: [
          {
            subscriptions: {
              some: {
                planVersionId: validPlanVersionId,
                endedAt: null,
                status: { in: ["active", "trialing", "past_due", "read_only"] },
              },
            },
          },
          {
            planGrants: {
              some: {
                planVersionId: validPlanVersionId,
                status: "active",
              },
            },
          },
        ],
      });
    }
    const rows = await this.db.billingAccount.findMany({
      take: 100,
      orderBy: { createdAt: "desc" },
      where: {
        ...(validStatus ? { status: validStatus } : {}),
        ...(validReviewFlag !== undefined
          ? { reviewFlag: validReviewFlag }
          : {}),
        ...(andClauses.length > 0 ? { AND: andClauses } : {}),
        ...(search
          ? {
              OR: [
                ...(isUuid ? [{ id: search }] : []),
                { email: { contains: search, mode: "insensitive" } },
                { externalRef: { contains: search, mode: "insensitive" } },
                {
                  owner: {
                    displayName: { contains: search, mode: "insensitive" },
                  },
                },
                {
                  owner: {
                    bindings: {
                      some: {
                        deletedAt: null,
                        subject: { contains: search, mode: "insensitive" },
                      },
                    },
                  },
                },
              ],
            }
          : {}),
      },
      include: {
        owner: { select: { id: true, displayName: true } },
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

  @Post("accounts")
  async createAccount(
    @Headers("authorization") auth: string | undefined,
    @Body() body: unknown,
  ) {
    const actorIdentityId = await this.staff.authorize(auth, "customers:write");
    const parsed = z
      .object({
        email: z.string().trim().email().max(320).nullable().optional(),
        displayName: z.string().trim().max(120).nullable().optional(),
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
    if (!parsed.success) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    const input = parsed.data;
    return json(
      await this.db.$transaction(async (tx) => {
        const identity = await tx.identity.create({
          data: { displayName: input.displayName || null },
        });
        const account = await tx.billingAccount.create({
          data: {
            kind: "personal",
            ownerIdentityId: identity.id,
            personalOwnerId: identity.id,
            email: input.email || null,
            country: input.country || null,
            locale: input.locale ?? "en-US",
          },
          include: {
            owner: { select: { id: true, displayName: true } },
            wallets: true,
          },
        });
        await tx.adminAuditLog.create({
          data: {
            actorIdentityId,
            action: "account.create",
            targetType: "BillingAccount",
            targetId: account.id,
            after: {
              kind: account.kind,
              status: account.status,
              locale: account.locale,
            },
          },
        });
        return account;
      }),
    );
  }

  @Get("accounts/:id")
  async accountDetail(
    @Headers("authorization") auth: string | undefined,
    @Param("id") accountId: string,
  ) {
    await this.staff.authorize(auth, "customers:read");
    if (!id.safeParse(accountId).success) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    const account = await this.db.billingAccount.findUnique({
      where: { id: accountId },
      include: {
        owner: {
          include: {
            _count: { select: { staffRoles: true } },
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
        },
        wallets: true,
        partner: { select: { id: true, disabledAt: true } },
        buckets: { take: 50, orderBy: { createdAt: "desc" } },
        operations: { take: 50, orderBy: { createdAt: "desc" } },
        planGrants: {
          take: 50,
          orderBy: { createdAt: "desc" },
          include: {
            plan: { select: { id: true, code: true, name: true } },
            planVersion: {
              select: {
                id: true,
                version: true,
                plan: { select: { id: true, code: true, name: true } },
              },
            },
          },
        },
        entitlementOverrides: { take: 50, orderBy: { createdAt: "desc" } },
        limitOverrides: { take: 50, orderBy: { createdAt: "desc" } },
        subscriptions: { take: 20, orderBy: { createdAt: "desc" } },
      },
    });
    if (!account) {
      throw new NotFoundException({ code: "ACCOUNT_NOT_FOUND" });
    }
    if (account.status === "deleted") {
      const deletion = await this.db.adminAuditLog.findFirst({
        where: {
          action: "account.delete",
          targetType: "BillingAccount",
          targetId: accountId,
        },
        orderBy: { createdAt: "desc" },
        select: { actorIdentityId: true },
      });
      return json({ ...account, deletedBy: deletion?.actorIdentityId ?? null });
    }
    return json(account);
  }

  @Post("accounts/:id")
  async updateAccount(
    @Headers("authorization") auth: string | undefined,
    @Param("id") accountId: string,
    @Body() body: unknown,
  ) {
    const actorIdentityId = await this.staff.authorize(auth, "customers:write");
    if (!id.safeParse(accountId).success) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    const parsed = z
      .object({
        expectedStatus: z.enum(["active", "suspended"]).optional(),
        status: z.enum(["active", "suspended"]).optional(),
        reviewFlag: z.boolean().optional(),
        email: z.string().trim().email().max(320).nullable().optional(),
        displayName: z.string().trim().max(120).nullable().optional(),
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
    if (!parsed.success) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    const input = parsed.data;
    const result = await this.db.$transaction(async (tx) => {
      const existing = await requireWritableAccount(tx, accountId);
      if (
        input.expectedStatus !== undefined &&
        existing.status !== input.expectedStatus
      )
        throw new ConflictException({ code: "LIFECYCLE_STATE_CHANGED" });
      const updated = await tx.billingAccount.update({
        where: { id: accountId },
        data: {
          ...(input.status !== undefined ? { status: input.status } : {}),
          ...(input.reviewFlag !== undefined
            ? { reviewFlag: input.reviewFlag }
            : {}),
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
      await tx.adminAuditLog.create({
        data: {
          actorIdentityId,
          action: "account.update",
          targetType: "BillingAccount",
          targetId: accountId,
          before: {
            status: existing.status,
            reviewFlag: existing.reviewFlag,
            locale: existing.locale,
          },
          after: {
            status: updated.status,
            reviewFlag: updated.reviewFlag,
            locale: updated.locale,
          },
        },
      });
      return { updated, statusChanged: existing.status !== updated.status };
    });
    if (result.statusChanged) {
      await this.apiKeyInvalidation?.publish({ scope: "account", accountId });
    }
    return json(result.updated);
  }

  @Post("accounts/:id/partner/status")
  async setPartnerStatus(
    @Headers("authorization") auth: string | undefined,
    @Param("id") accountId: string,
    @Body() body: unknown,
  ) {
    const actorIdentityId = await this.staff.authorize(auth, "customers:write");
    const parsed = z.object({ enabled: z.boolean() }).strict().safeParse(body);
    if (!id.safeParse(accountId).success || !parsed.success) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    return json(
      await this.db.$transaction(async (tx) => {
        await requireWritableAccount(tx, accountId);
        const partner = await tx.partner.findUnique({ where: { accountId } });
        if (!partner) throw new NotFoundException({ code: "NOT_FOUND" });
        if (parsed.data.enabled === !partner.disabledAt) return partner;
        const updated = await tx.partner.update({
          where: { accountId },
          data: { disabledAt: parsed.data.enabled ? null : new Date() },
        });
        await tx.adminAuditLog.create({
          data: {
            actorIdentityId,
            action: "partner.updateStatus",
            targetType: "partner",
            targetId: partner.id,
            before: {
              accountId,
              disabledAt: partner.disabledAt?.toISOString() ?? null,
            },
            after: {
              accountId,
              disabledAt: updated.disabledAt?.toISOString() ?? null,
            },
          },
        });
        return updated;
      }),
    );
  }

  @Post("accounts/:id/delete")
  async deleteAccount(
    @Headers("authorization") auth: string | undefined,
    @Param("id") accountId: string,
  ) {
    const actorIdentityId = await this.staff.authorize(auth, "customers:write");
    if (!id.safeParse(accountId).success) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    const result = await this.db.$transaction((tx) =>
      deleteBillingAccount(tx, accountId, actorIdentityId),
    );
    if (result.deletedNow) {
      await this.apiKeyInvalidation?.publish({ scope: "account", accountId });
    }
    return json(result.updated);
  }

  @Post("accounts/:id/plan-grants")
  async createPlanGrant(
    @Headers("authorization") auth: string | undefined,
    @Param("id") accountId: string,
    @Body() body: unknown,
  ) {
    const actorIdentityId = await this.staff.authorize(auth, "customers:write");
    if (!id.safeParse(accountId).success) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    const parsed = z
      .object({
        productId: id,
        planId: id.nullable().optional(),
        planVersionId: id.nullable().optional(),
        source: z
          .enum(["default", "referral", "promo", "manual", "beta"])
          .default("manual"),
        sourceId: z.string().trim().max(200).nullable().optional(),
        idempotencyKey: z.string().trim().min(1).max(200).optional(),
        endsAt: z.iso.datetime().nullable().optional(),
        reason: z.string().trim().max(500).nullable().optional(),
      })
      .strict()
      .safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    const input = parsed.data;
    const isDefault = input.source === "default";
    if (isDefault && (!input.planId || input.planVersionId)) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    if (!isDefault && (!input.planVersionId || input.planId)) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    const idempotencyKey =
      input.idempotencyKey ??
      (isDefault ? `default:${accountId}` : `admin:${crypto.randomUUID()}`);
    return json(
      await this.db.$transaction(async (tx) => {
        await requireWritableAccount(tx, accountId);
        const product = await tx.product.findUnique({
          where: { id: input.productId },
        });
        if (!product)
          throw new NotFoundException({ code: "PRODUCT_NOT_FOUND" });

        if (isDefault) {
          await this.lockPlan(tx, input.planId!);
          const plan = await tx.plan.findUnique({
            where: { id: input.planId! },
          });
          if (!plan) throw new NotFoundException({ code: "PLAN_NOT_FOUND" });
          if (plan.visibility === "archived")
            throw new ConflictException({ code: "PLAN_ARCHIVED" });
          if (!plan.productScope.includes(product.code)) {
            throw new BadRequestException({
              code: "PLAN_PRODUCT_SCOPE_MISMATCH",
            });
          }
        } else {
          const version = await tx.planVersion.findUnique({
            where: { id: input.planVersionId! },
            include: { plan: true },
          });
          if (!version)
            throw new NotFoundException({ code: "PLAN_VERSION_NOT_FOUND" });
          if (!version.publishedAt || version.revokedAt) {
            throw new ConflictException({ code: "PLAN_VERSION_NOT_ACTIVE" });
          }
          await this.lockPlan(tx, version.planId);
          const plan = await tx.plan.findUniqueOrThrow({
            where: { id: version.planId },
          });
          if (plan.visibility === "archived")
            throw new ConflictException({ code: "PLAN_ARCHIVED" });
          if (!plan.productScope.includes(product.code)) {
            throw new BadRequestException({
              code: "PLAN_PRODUCT_SCOPE_MISMATCH",
            });
          }
        }

        const grant = await tx.planGrant.create({
          data: {
            accountId,
            productId: input.productId,
            planId: isDefault ? input.planId! : null,
            planVersionId: isDefault ? null : input.planVersionId!,
            source: input.source,
            sourceId: input.sourceId ?? null,
            status: "active",
            idempotencyKey,
            startsAt: new Date(),
            endsAt: input.endsAt ? new Date(input.endsAt) : null,
          },
        });
        await tx.adminAuditLog.create({
          data: {
            actorIdentityId,
            action: "planGrant.create",
            targetType: "PlanGrant",
            targetId: grant.id,
            after: {
              accountId,
              productId: grant.productId,
              planId: grant.planId,
              planVersionId: grant.planVersionId,
              source: grant.source,
              ...(input.reason ? { reason: input.reason } : {}),
            },
          },
        });
        await this.webhooks?.enqueueEvent(tx, {
          productId: grant.productId,
          type: "entitlements.changed",
          data: {
            accountId,
            source: "planGrant.create",
            grantId: grant.id,
          },
        });
        return grant;
      }),
    );
  }

  @Post("accounts/:id/plan-grants/:grantId/revoke")
  async revokePlanGrant(
    @Headers("authorization") auth: string | undefined,
    @Param("id") accountId: string,
    @Param("grantId") grantId: string,
  ) {
    const actorIdentityId = await this.staff.authorize(auth, "customers:write");
    if (!id.safeParse(accountId).success || !id.safeParse(grantId).success) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    return json(
      await this.db.$transaction(async (tx) => {
        const existing = await tx.planGrant.findFirst({
          where: { id: grantId, accountId },
        });
        if (!existing) throw new NotFoundException({ code: "GRANT_NOT_FOUND" });
        const updated = await tx.planGrant.update({
          where: { id: grantId },
          data: { status: "revoked" },
        });
        await tx.adminAuditLog.create({
          data: {
            actorIdentityId,
            action: "planGrant.revoke",
            targetType: "PlanGrant",
            targetId: grantId,
            before: { status: existing.status },
            after: { status: "revoked" },
          },
        });
        await this.webhooks?.enqueueEvent(tx, {
          productId: existing.productId,
          type: "entitlements.changed",
          data: {
            accountId,
            source: "planGrant.revoke",
            grantId,
          },
        });
        return updated;
      }),
    );
  }

  @Post("accounts/:id/entitlement-overrides")
  async createEntitlementOverride(
    @Headers("authorization") auth: string | undefined,
    @Param("id") accountId: string,
    @Body() body: unknown,
  ) {
    const actorIdentityId = await this.staff.authorize(auth, "customers:write");
    if (!id.safeParse(accountId).success) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    const parsed = z
      .object({
        productId: id,
        key: z.string().trim().min(1).max(120),
        value: z.union([z.boolean(), z.number(), z.string()]),
        reason: z.string().trim().min(1).max(500),
        expiresAt: z.iso.datetime().nullable().optional(),
      })
      .strict()
      .safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    const input = parsed.data;
    return json(
      await this.db.$transaction(async (tx) => {
        await requireWritableAccount(tx, accountId);
        const definition = await tx.productEntitlementKey.findUnique({
          where: {
            productId_key: { productId: input.productId, key: input.key },
          },
          select: { deprecatedAt: true },
        });
        if (definition?.deprecatedAt)
          throw new BadRequestException({ code: "RETIRED_CATALOG_KEY" });

        const override = await tx.entitlementOverride.create({
          data: {
            accountId,
            productId: input.productId,
            key: input.key,
            value: input.value,
            reason: input.reason,
            createdBy: actorIdentityId,
            expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
          },
        });
        await tx.adminAuditLog.create({
          data: {
            actorIdentityId,
            action: "entitlementOverride.create",
            targetType: "EntitlementOverride",
            targetId: override.id,
            after: {
              accountId,
              productId: override.productId,
              key: override.key,
              value: override.value,
              reason: override.reason,
            },
          },
        });
        await this.webhooks?.enqueueEvent(tx, {
          productId: override.productId,
          type: "entitlements.changed",
          data: {
            accountId,
            source: "entitlementOverride.create",
            overrideId: override.id,
            key: override.key,
          },
        });
        return override;
      }),
    );
  }

  @Post("accounts/:id/entitlement-overrides/:overrideId/revoke")
  async revokeEntitlementOverride(
    @Headers("authorization") auth: string | undefined,
    @Param("id") accountId: string,
    @Param("overrideId") overrideId: string,
  ) {
    const actorIdentityId = await this.staff.authorize(auth, "customers:write");
    if (!id.safeParse(accountId).success || !id.safeParse(overrideId).success) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    return json(
      await this.db.$transaction(async (tx) => {
        const existing = await tx.entitlementOverride.findFirst({
          where: { id: overrideId, accountId },
        });
        if (!existing)
          throw new NotFoundException({ code: "OVERRIDE_NOT_FOUND" });
        const updated = await tx.entitlementOverride.update({
          where: { id: overrideId },
          data: { revokedAt: new Date() },
        });
        await tx.adminAuditLog.create({
          data: {
            actorIdentityId,
            action: "entitlementOverride.revoke",
            targetType: "EntitlementOverride",
            targetId: overrideId,
            before: { revokedAt: existing.revokedAt },
            after: { revokedAt: updated.revokedAt },
          },
        });
        await this.webhooks?.enqueueEvent(tx, {
          productId: existing.productId,
          type: "entitlements.changed",
          data: {
            accountId,
            source: "entitlementOverride.revoke",
            overrideId,
            key: existing.key,
          },
        });
        return updated;
      }),
    );
  }

  @Post("accounts/:id/limit-overrides")
  async createLimitOverride(
    @Headers("authorization") auth: string | undefined,
    @Param("id") accountId: string,
    @Body() body: unknown,
  ) {
    const actorIdentityId = await this.staff.authorize(auth, "customers:write");
    if (!id.safeParse(accountId).success) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    const parsed = z
      .object({
        productId: id,
        rule: z
          .object({
            scope: z.enum(["account", "actor"]),
            window: z.enum(["minute", "hour", "day", "month"]),
            meter: z.enum(["credits", "requests", "cost_nanos"]),
            max: z.string().regex(/^(0|[1-9][0-9]{0,18})$/),
            feature: z.string().optional(),
          })
          .strict(),
        reason: z.string().trim().min(1).max(500),
        expiresAt: z.iso.datetime().nullable().optional(),
      })
      .strict()
      .safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    const input = parsed.data;
    return json(
      await this.db.$transaction(async (tx) => {
        await requireWritableAccount(tx, accountId);
        const override = await tx.limitOverride.create({
          data: {
            accountId,
            productId: input.productId,
            rule: input.rule,
            reason: input.reason,
            createdBy: actorIdentityId,
            expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
          },
        });
        await tx.adminAuditLog.create({
          data: {
            actorIdentityId,
            action: "limitOverride.create",
            targetType: "LimitOverride",
            targetId: override.id,
            after: {
              accountId,
              productId: override.productId,
              rule: override.rule,
              reason: override.reason,
            },
          },
        });
        await this.webhooks?.enqueueEvent(tx, {
          productId: override.productId,
          type: "entitlements.changed",
          data: {
            accountId,
            source: "limitOverride.create",
            overrideId: override.id,
          },
        });
        return override;
      }),
    );
  }

  @Post("accounts/:id/limit-overrides/:overrideId/revoke")
  async revokeLimitOverride(
    @Headers("authorization") auth: string | undefined,
    @Param("id") accountId: string,
    @Param("overrideId") overrideId: string,
  ) {
    const actorIdentityId = await this.staff.authorize(auth, "customers:write");
    if (!id.safeParse(accountId).success || !id.safeParse(overrideId).success) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    return json(
      await this.db.$transaction(async (tx) => {
        const existing = await tx.limitOverride.findFirst({
          where: { id: overrideId, accountId },
        });
        if (!existing)
          throw new NotFoundException({ code: "OVERRIDE_NOT_FOUND" });
        const updated = await tx.limitOverride.update({
          where: { id: overrideId },
          data: { revokedAt: new Date() },
        });
        await tx.adminAuditLog.create({
          data: {
            actorIdentityId,
            action: "limitOverride.revoke",
            targetType: "LimitOverride",
            targetId: overrideId,
            before: { revokedAt: existing.revokedAt },
            after: { revokedAt: updated.revokedAt },
          },
        });
        await this.webhooks?.enqueueEvent(tx, {
          productId: existing.productId,
          type: "entitlements.changed",
          data: {
            accountId,
            source: "limitOverride.revoke",
            overrideId,
          },
        });
        return updated;
      }),
    );
  }

  @Get("audit")
  async audit(
    @Headers("authorization") auth?: string,
    @Query("targetId") targetId?: string,
  ) {
    await this.staff.authorize(auth, "audit:read");
    const rows = await this.db.adminAuditLog.findMany({
      ...(targetId ? { where: { targetId } } : {}),
      take: 200,
      orderBy: { createdAt: "desc" },
    });
    return json(await enrichAuditLogs(this.db, rows));
  }

  @Get("staff")
  async staffList(
    @Headers("authorization") auth?: string,
    @Query("q") q?: string,
    @Query("includeAll") includeAll?: string,
  ) {
    const showAll = includeAll === "true";
    await this.staff.authorize(auth, showAll ? "staff:manage" : "staff:read");
    const search = q?.trim() || "";
    const isUuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        search,
      );
    const where: Prisma.IdentityWhereInput = {
      deletedAt: null,
      ...(showAll ? {} : { staffRoles: { some: {} } }),
      ...(search
        ? {
            OR: [
              ...(isUuid ? [{ id: search }] : []),
              { displayName: { contains: search, mode: "insensitive" } },
              {
                personalAccount: {
                  email: { contains: search, mode: "insensitive" },
                },
              },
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
        personalAccount: { select: { id: true, email: true } },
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
    await this.staff.authorize(auth, "staff:read");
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
    const actorIdentityId = await this.staff.authorize(auth, "staff:manage");
    const parsedId = id.safeParse(staffId);
    if (!parsedId.success) {
      throw new BadRequestException({ code: "INVALID_STAFF_ID" });
    }
    const schema = z
      .object({
        displayName: z.string().trim().max(120).nullable().optional(),
        roles: z
          .array(z.enum(["owner", "admin", "analyst", "support", "viewer"]))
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
            before: {
              displayName: existing.displayName,
              roles: existing.staffRoles.map((r) => r.role),
            },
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

  @Get("usage/trend")
  async usageTrend(
    @Headers("authorization") auth: string | undefined,
    @Query() query: unknown,
  ) {
    await this.staff.authorize(auth, "analytics:read");
    const parsed = z
      .object({
        productId: id.optional(),
        days: z.coerce.number().int().min(1).max(90).default(30),
      })
      .safeParse(query);
    if (!parsed.success) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    const { productId: trendProductId, days } = parsed.data;
    const now = new Date();
    const from = new Date(
      Date.UTC(
        now.getUTCFullYear(),
        now.getUTCMonth(),
        now.getUTCDate() - days + 1,
      ),
    );
    return json(
      await this.db.$queryRaw`
      SELECT date_trunc('day', "occurredAt", 'UTC') AS "occurredAt",
        SUM("costNanos")::text AS "costNanos",
        SUM("creditsChargedMilli")::text AS "creditsChargedMilli",
        COUNT(*) AS "requests"
      FROM "UsageEvent"
      WHERE "occurredAt" >= ${from} AND "occurredAt" <= ${now}
        ${trendProductId ? Prisma.sql`AND "productId" = ${trendProductId}::uuid` : Prisma.empty}
      GROUP BY 1
    `,
    );
  }

  @Get("usage")
  async usage(
    @Headers("authorization") auth?: string,
    @Query("productId") productId?: string,
    @Query("accountId") accountId?: string,
    @Query("traceId") traceId?: string,
    @Query("provider") provider?: string,
    @Query("status") status?: string,
    @Query("limit") limit?: string,
    @Query("before") beforeRaw?: string,
    @Query("beforeId") beforeId?: string,
    @Query("model") model?: string,
    @Query("from") from?: string,
    @Query("to") to?: string,
  ) {
    await this.staff.authorize(auth, "analytics:read");
    const parsedQuery = z
      .object({
        productId: id.optional(),
        accountId: id.optional(),
        traceId: z.string().trim().min(1).max(200).optional(),
        provider: z.string().trim().min(1).max(80).optional(),
        model: name.optional(),
        status: z.enum(["ok", "error", "partial"]).optional(),
        limit: z.coerce.number().int().min(1).max(500).default(100),
        before: z.iso.datetime().optional(),
        beforeId: id.optional(),
        from: z.iso.datetime().optional(),
        to: z.iso.datetime().optional(),
      })
      .refine((q) => !q.beforeId || q.before)
      .safeParse({
        productId: productId || undefined,
        accountId: accountId || undefined,
        traceId: traceId || undefined,
        provider: provider || undefined,
        status: status || undefined,
        limit: limit || undefined,
        before: beforeRaw || undefined,
        beforeId: beforeId || undefined,
        model: model || undefined,
        from: from || undefined,
        to: to || undefined,
      });
    if (!parsedQuery.success) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    const q = parsedQuery.data;
    const before = q.before ? new Date(q.before) : undefined;
    const upperBounds = [q.to, q.beforeId ? undefined : q.before]
      .filter((value): value is string => value !== undefined)
      .map((value) => Date.parse(value));
    const until = upperBounds.length
      ? new Date(Math.min(...upperBounds))
      : undefined;
    const rows = await this.db.usageEvent.findMany({
      where: {
        ...(q.productId ? { productId: q.productId } : {}),
        ...(q.accountId ? { accountId: q.accountId } : {}),
        ...(q.traceId ? { traceId: q.traceId } : {}),
        ...(q.provider ? { provider: q.provider } : {}),
        ...(q.model ? { model: q.model } : {}),
        ...(q.status ? { status: q.status } : {}),
        occurredAt: {
          ...(q.from ? { gte: new Date(q.from) } : {}),
          ...(until ? { lt: until } : {}),
        },
        ...(before && q.beforeId
          ? {
              OR: [
                { occurredAt: { lt: before } },
                { occurredAt: before, id: { lt: q.beforeId } },
              ],
            }
          : {}),
      },
      take: q.limit,
      orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
    });
    const rateIds = [
      ...new Set(
        rows.flatMap((row) =>
          row.creditRateVersionId ? [row.creditRateVersionId] : [],
        ),
      ),
    ];
    const rates = rateIds.length
      ? await this.db.creditRateVersion.findMany({
          where: { id: { in: rateIds } },
          select: { id: true, creditValueMicros: true },
        })
      : [];
    const rateValues = new Map(
      rates.map((rate) => [rate.id, rate.creditValueMicros]),
    );
    return json(
      rows.map((row) => {
        const rate = row.creditRateVersionId
          ? rateValues.get(row.creditRateVersionId)
          : undefined;
        const valueNanos =
          rate === undefined ? null : row.creditsChargedMilli * rate;
        return {
          ...row,
          valueNanos,
          marginNanos: valueNanos === null ? null : valueNanos - row.costNanos,
        };
      }),
    );
  }

  @Get("catalog")
  async catalog(@Headers("authorization") auth?: string) {
    await this.staff.authorize(auth, "catalog:read");
    const [
      products,
      features,
      prices,
      rates,
      plans,
      versions,
      offers,
      keys,
      aiModels,
      modelPrices,
      markups,
      productAiModels,
      tasks,
      limitPolicies,
      entitlementKeys,
      quotaKeys,
      creditPacks,
      creditPackOffers,
      webhookEndpoints,
      productProviderCredentials,
    ] = await Promise.all([
      this.db.product.findMany({
        orderBy: [
          { sortOrder: { sort: "asc", nulls: "last" } },
          { createdAt: "desc" },
          { id: "asc" },
        ],
      }),
      this.db.productFeature.findMany({ take: 500 }),
      this.db.featurePrice.findMany({ take: 500 }),
      this.db.creditRateVersion.findMany({ take: 500 }),
      this.db.plan.findMany({
        take: 500,
        orderBy: [{ sortOrder: "asc" }, { createdAt: "desc" }],
      }),
      this.db.planVersion.findMany({
        take: 500,
        include: {
          _count: {
            select: {
              subscriptions: {
                where: {
                  endedAt: null,
                  status: {
                    in: ["active", "trialing", "past_due", "read_only"],
                  },
                },
              },
              planGrants: {
                where: { status: "active" },
              },
            },
          },
        },
      }),
      this.db.offer.findMany({ take: 500, orderBy: { createdAt: "desc" } }),
      this.db.productApiKey.findMany({
        take: 500,
        select: {
          id: true,
          productId: true,
          name: true,
          prefix: true,
          scopes: true,
          status: true,
          lastUsedAt: true,
          expiresAt: true,
          createdAt: true,
          revokedAt: true,
        },
      }),
      this.db.aiModel.findMany({
        take: 500,
        orderBy: [{ provider: "asc" }, { model: "asc" }, { variant: "asc" }],
      }),
      this.db.modelPriceVersion.findMany({
        take: 500,
        orderBy: [{ effectiveFrom: "desc" }, { version: "desc" }],
        include: { items: true },
      }),
      this.db.markupPolicyVersion.findMany({
        take: 500,
        orderBy: [{ effectiveFrom: "desc" }, { version: "desc" }],
      }),
      this.db.productAiModel.findMany({
        take: 500,
        orderBy: { createdAt: "desc" },
      }),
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
      this.db.creditPackOffer.findMany({
        take: 500,
        orderBy: { createdAt: "desc" },
      }),
      this.db.productWebhookEndpoint.findMany({
        take: 200,
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          productId: true,
          url: true,
          keyHint: true,
          keyVersion: true,
          previousSecretExpiresAt: true,
          events: true,
          status: true,
          createdAt: true,
          updatedAt: true,
        },
      }),
      this.db.productProviderCredential
        ? this.db.productProviderCredential.findMany({
            take: 500,
            orderBy: [{ productId: "asc" }, { provider: "asc" }],
            select: {
              id: true,
              productId: true,
              provider: true,
              keyHint: true,
              keyVersion: true,
              config: true,
              status: true,
              lastUsedAt: true,
              createdAt: true,
              updatedAt: true,
            },
          })
        : Promise.resolve([]),
    ]);
    return json({
      products,
      features,
      prices,
      rates,
      plans,
      versions,
      offers,
      keys,
      aiModels: aiModels.map((model) => ({
        ...model,
        ...legacyModelCapabilities(model.capabilities),
      })),
      modelPrices,
      markups,
      productAiModels,
      tasks: await this.visibleCatalogTasks(auth, tasks),
      limitPolicies,
      entitlementKeys,
      quotaKeys,
      creditPacks,
      creditPackOffers,
      webhookEndpoints,
      productProviderCredentials,
    });
  }
  private async visibleCatalogTasks<
    T extends { kind: string; details: unknown },
  >(auth: string | undefined, tasks: T[]) {
    if (!tasks.some((task) => task.kind === "account_provider_erasure"))
      return tasks;
    const { permissions } = await this.staff.resolveStaff(auth);
    return permissions.includes("customers:write")
      ? tasks
      : tasks.filter((task) => task.kind !== "account_provider_erasure");
  }

  @Post("products/reorder")
  async reorderProducts(
    @Headers("authorization") auth: string | undefined,
    @Body() body: unknown,
  ) {
    const actorIdentityId = await this.staff.authorize(auth, "catalog:write");
    const parsed = z.object({ productIds: z.array(id).min(1) }).safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    const { productIds } = parsed.data;
    const orderedIds = new Set(productIds);
    if (orderedIds.size !== productIds.length) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }

    return this.db.$transaction(async (tx) => {
      // Serialize reorders and keep the product set stable until the order is saved.
      await tx.$executeRaw`LOCK TABLE "Product" IN SHARE ROW EXCLUSIVE MODE`;
      const products = await tx.product.findMany({ select: { id: true } });
      if (
        products.length !== orderedIds.size ||
        products.some((product) => !orderedIds.has(product.id))
      ) {
        throw new ConflictException({ code: "INVALID_REQUEST" });
      }
      const updated = await tx.$executeRaw`
        UPDATE "Product" AS product
        SET "sortOrder" = ordering.position - 1
        FROM unnest(${productIds}::uuid[]) WITH ORDINALITY AS ordering(id, position)
        WHERE product.id = ordering.id
          AND product."sortOrder" IS DISTINCT FROM ordering.position - 1
      `;
      if (updated > 0) {
        await tx.adminAuditLog.create({
          data: {
            actorIdentityId,
            action: "reorderProducts",
            targetType: "catalog",
            targetId: "products",
            after: { productIds },
          },
        });
      }
      return { productIds };
    });
  }

  @Post("models/pricing-sync/preview")
  async previewPricingSync(
    @Headers("authorization") auth: string | undefined,
    @Body() body: unknown,
  ) {
    await this.staff.authorize(auth, "catalog:read");
    const parsed = pricingSyncPreviewRequestSchema.safeParse(body);
    if (!parsed.success)
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    return json(
      await this.requirePricingSyncService().preview(parsed.data.source),
    );
  }

  @Post("models/pricing-sync/apply")
  async applyPricingSync(
    @Headers("authorization") auth: string | undefined,
    @Body() body: unknown,
  ) {
    const actorIdentityId = await this.staff.authorize(auth, "catalog:write");
    const parsed = pricingSyncApplyRequestSchema.safeParse(body);
    if (!parsed.success)
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    return json(
      await this.requirePricingSyncService().apply(
        parsed.data,
        actorIdentityId,
      ),
    );
  }

  @Post("catalog")
  async change(
    @Headers("authorization") auth: string | undefined,
    @Body() body: unknown,
  ) {
    const parsed = actionSchema.safeParse(body);
    if (!parsed.success)
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    const input = parsed.data;
    const actorIdentityId = await this.staff.authorize(
      auth,
      input.action === "resolveTask" ? "customers:write" : true,
    );
    let invalidation: ApiKeyInvalidationPayload | undefined;
    const operation = this.db.$transaction(async (tx) => {
      const now = new Date();
      let result: { id: string };
      let secret: string | undefined;
      let before: Prisma.InputJsonObject | undefined;
      switch (input.action) {
        case "aiModel":
          result = await tx.aiModel.create({
            data: {
              provider: input.provider,
              model: input.model,
              variant: input.variant,
              kind: input.kind,
              ...(input.status ? { status: input.status } : {}),
              ...(input.displayName !== undefined
                ? { displayName: input.displayName || null }
                : {}),
              capabilities: parseModelCapabilities(input.kind, input),
            },
          });
          break;
        case "productAiModel": {
          if (input.isActive !== false)
            await this.validateActiveModelPrice(tx, input.modelId, now);
          if (input.requires && Object.keys(input.requires).length > 0) {
            await this.validateRequires(tx, input.productId, input.requires);
          }
          await tx.productAiModel.upsert({
            where: {
              productId_modelId: {
                productId: input.productId,
                modelId: input.modelId,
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
              modelId: input.modelId,
              isActive: input.isActive ?? true,
              ...(input.requires !== undefined
                ? { requires: input.requires as Prisma.InputJsonValue }
                : {}),
            },
          });
          result = { id: `${input.productId}_${input.modelId}` };
          break;
        }
        case "productAiModelsBatch": {
          const uniqueModelIds = Array.from(new Set(input.modelIds));
          if (input.requires && Object.keys(input.requires).length > 0) {
            await this.validateRequires(tx, input.productId, input.requires);
          }
          for (const modelId of uniqueModelIds) {
            if (input.isActive !== false)
              await this.validateActiveModelPrice(tx, modelId, now);
            await tx.productAiModel.upsert({
              where: {
                productId_modelId: {
                  productId: input.productId,
                  modelId,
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
                modelId,
                isActive: input.isActive ?? true,
                ...(input.requires !== undefined
                  ? { requires: input.requires as Prisma.InputJsonValue }
                  : {}),
              },
            });
          }
          result = { id: input.productId };
          break;
        }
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
              isActive: input.isActive,
            },
          });
          break;
        case "updateLimitPolicy": {
          if (input.isActive !== undefined) {
            const previous = await tx.limitPolicy.findUnique({
              where: { id: input.id },
              select: { id: true, isActive: true },
            });
            if (previous) before = buildCatalogAuditSnapshot(previous);
          }
          result = await tx.limitPolicy.update({
            where: {
              id: input.id,
              ...(input.expectedLifecycleValue === undefined
                ? {}
                : { isActive: input.expectedLifecycleValue }),
            },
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
        }
        case "entitlementKey": {
          const validMerge =
            input.type === "bool"
              ? input.merge === "or"
              : input.merge === "max";
          if (!validMerge) {
            throw new BadRequestException({
              code: "INVALID_ENTITLEMENT_CONFIGURATION",
            });
          }
          const enumValues = input.type === "enum" ? input.enumValues : [];
          if (
            input.type === "enum" &&
            (enumValues.length === 0 ||
              new Set(enumValues).size !== enumValues.length)
          ) {
            throw new BadRequestException({
              code: "INVALID_ENTITLEMENT_CONFIGURATION",
            });
          }
          result = await tx.productEntitlementKey.create({
            data: {
              productId: input.productId,
              key: input.key,
              type: input.type,
              merge: input.merge,
              enumValues,
              keepOnReadOnly: input.keepOnReadOnly,
              description: input.description,
            },
          });
          break;
        }
        case "updateEntitlementKey": {
          if (input.deprecated !== undefined) {
            const previous = await tx.productEntitlementKey.findUnique({
              where: { id: input.id },
              select: { id: true, deprecatedAt: true },
            });
            if (previous) before = buildCatalogAuditSnapshot(previous);
          }
          const existing = await tx.productEntitlementKey.findUnique({
            where: { id: input.id },
          });
          if (!existing) {
            throw new NotFoundException({ code: "NOT_FOUND" });
          }
          let enumValues: string[] | undefined;
          if (existing.type === "enum" && input.enumValues !== undefined) {
            if (
              input.enumValues.length === 0 ||
              new Set(input.enumValues).size !== input.enumValues.length
            ) {
              throw new BadRequestException({
                code: "INVALID_ENTITLEMENT_CONFIGURATION",
              });
            }
            enumValues = input.enumValues;
          }
          result = await tx.productEntitlementKey.update({
            where: { id: input.id },
            data: {
              ...(input.deprecated !== undefined
                ? { deprecatedAt: input.deprecated ? now : null }
                : {}),
              ...(enumValues !== undefined ? { enumValues } : {}),
              ...(input.keepOnReadOnly !== undefined
                ? { keepOnReadOnly: input.keepOnReadOnly }
                : {}),
              ...(input.description !== undefined
                ? { description: input.description }
                : {}),
            },
          });
          break;
        }
        case "resolveTask": {
          const task = await tx.adminTask.findUniqueOrThrow({
            where: { id: input.id },
          });
          const erasure = task.kind === "account_provider_erasure";
          if (erasure) {
            if (input.status === "dismissed" || task.status !== "open") {
              throw new ConflictException({ code: "INVALID_REQUEST" });
            }
            if (task.accountId) {
              await tx.subscription.updateMany({
                where: {
                  accountId: task.accountId,
                  source: { not: "manual" },
                  status: { not: "expired" },
                },
                data: { status: "expired", endedAt: now },
              });
            }
          }
          result = await tx.adminTask.update({
            where: { id: input.id },
            data: {
              status: input.status ?? "resolved",
              resolvedAt: now,
              ...(erasure ? { details: {} } : {}),
            },
          });
          break;
        }
        case "endVersion":
          result = await tx.planVersion.update({
            where: { id: input.id },
            data: { effectiveTo: new Date(input.effectiveTo) },
          });
          break;
        case "publish": {
          const effectiveFrom = input.effectiveFrom
            ? new Date(input.effectiveFrom)
            : now;
          const args = {
            where: { id: input.id, publishedAt: null },
            data: {
              publishedAt: now,
              effectiveFrom,
            },
          };
          if (input.target !== "modelPrice" && args.data.effectiveFrom < now)
            throw new BadRequestException({ code: "INVALID_EFFECTIVE_FROM" });
          if (input.target === "version") {
            const draft = await tx.planVersion.findUnique({
              where: { id: input.id },
            });
            if (draft && !draft.publishedAt) {
              await this.lockPlan(tx, draft.planId);
              await this.validatePlanVersionPayload(
                tx,
                draft.planId,
                {
                  creditGrants: draft.creditGrants,
                  trialCreditGrants: draft.trialCreditGrants,
                  quotas: draft.quotas,
                  limits: draft.limits,
                  entitlements: draft.entitlements,
                  requiresBasePlanId: draft.requiresBasePlanId,
                },
                draft,
              );
            }
          }
          if (input.target === "modelPrice") {
            const draft = await tx.modelPriceVersion.findUnique({
              where: { id: input.id },
              include: { aiModel: true, items: true },
            });
            if (draft && !draft.publishedAt)
              validateModelPrice(draft.aiModel, draft.items);
          }
          const rows =
            input.target === "version"
              ? await tx.planVersion.updateMany(args)
              : input.target === "rate"
                ? await tx.creditRateVersion.updateMany(args)
                : input.target === "markup"
                  ? await tx.markupPolicyVersion.updateMany(args)
                  : input.target === "price"
                    ? await tx.featurePrice.updateMany(args)
                    : await tx.modelPriceVersion.updateMany({
                        where: args.where,
                        data: { ...args.data, approvedBy: actorIdentityId },
                      });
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
        case "modelPrice":
          result = await tx.modelPriceVersion.create({
            data: {
              modelId: input.modelId,
              version: input.version,
              effectiveFrom: new Date(input.effectiveFrom),
              source: "manual",
              approvedBy: actorIdentityId,
              items: {
                create: input.items.map((item) => ({
                  ...item,
                  tier: item.tier ?? undefined,
                  billingIncrement:
                    item.billingIncrement === undefined
                      ? null
                      : BigInt(item.billingIncrement),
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
        case "updateModelPrice": {
          const existing = await tx.modelPriceVersion.findUnique({
            where: { id: input.id },
            select: { id: true, publishedAt: true },
          });
          if (!existing) {
            throw new NotFoundException({ code: "PRICE_VERSION_NOT_FOUND" });
          }
          if (existing.publishedAt) {
            throw new ConflictException({ code: "VERSION_NOT_DRAFT" });
          }
          if (input.items) {
            await tx.modelPriceItem.deleteMany({
              where: { priceVersionId: input.id },
            });
          }
          result = await tx.modelPriceVersion.update({
            where: { id: input.id },
            data: {
              ...(input.effectiveFrom
                ? { effectiveFrom: new Date(input.effectiveFrom) }
                : {}),
              ...(input.items
                ? {
                    items: {
                      create: input.items.map((item) => ({
                        ...item,
                        tier: item.tier ?? undefined,
                        billingIncrement:
                          item.billingIncrement === undefined
                            ? null
                            : BigInt(item.billingIncrement),
                        minBillableUnits:
                          item.minBillableUnits === undefined
                            ? undefined
                            : BigInt(item.minBillableUnits),
                        unitNanos: BigInt(item.unitNanos),
                        per: BigInt(item.per),
                      })),
                    },
                  }
                : {}),
            },
          });
          break;
        }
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
          if (input.requires && Object.keys(input.requires).length > 0) {
            await this.validateRequires(tx, input.productId, input.requires);
          }
          if (input.defaultModelId) {
            if (input.pricing !== "metered") {
              throw new BadRequestException({
                code: "INVALID_DEFAULT_MODEL",
              });
            }
            const linked = await tx.productAiModel.findUnique({
              where: {
                productId_modelId: {
                  productId: input.productId,
                  modelId: input.defaultModelId,
                },
              },
              include: { aiModel: true },
            });
            if (
              !linked ||
              !linked.isActive ||
              linked.aiModel.status === "disabled"
            ) {
              throw new BadRequestException({
                code: "INVALID_DEFAULT_MODEL",
              });
            }
          }
          result = await tx.productFeature.create({
            data: {
              productId: input.productId,
              key: input.key,
              pricing: input.pricing,
              ...(input.requires !== undefined
                ? { requires: input.requires as Prisma.InputJsonValue }
                : {}),
              ...(input.defaultModelId !== undefined
                ? { defaultModelId: input.defaultModelId }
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
          try {
            validateWebhookUrl(input.url);
          } catch (error) {
            if (error instanceof WebhookUrlError) {
              throw new BadRequestException({ code: error.code });
            }
            throw error;
          }
          const events = [...new Set(input.events)];
          const endpointId = randomUUID();
          secret = generateWebhookSecret();
          let encrypted: { ciphertext: string; keyVersion: number };
          try {
            encrypted = encryptSecret(
              secret,
              webhookAad(input.productId, endpointId),
            );
          } catch (error) {
            if (error instanceof CredentialsCryptoError) {
              throw new ServiceUnavailableException({ code: error.code });
            }
            throw error;
          }
          result = await tx.productWebhookEndpoint.create({
            data: {
              id: endpointId,
              productId: input.productId,
              url: input.url,
              events,
              secretEncrypted: encrypted.ciphertext,
              keyVersion: encrypted.keyVersion,
              keyHint: makeKeyHint(secret),
            },
          });
          break;
        }
        case "rate": {
          const version =
            input.version ??
            ((
              await tx.creditRateVersion.aggregate({
                where: { productId: input.productId },
                _max: { version: true },
              })
            )._max.version ?? 0) + 1;
          result = await tx.creditRateVersion.create({
            data: {
              productId: input.productId,
              version,
              creditValueMicros: BigInt(input.creditValueMicros),
              effectiveFrom: now,
            },
          });
          break;
        }
        case "plan":
          result = await tx.plan.create({
            data: {
              code: input.code,
              name: input.name,
              productScope: input.productScope,
              kind: input.kind,
              visibility: input.visibility,
              sortOrder: input.sortOrder,
              ...(input.display !== undefined
                ? { display: input.display as Prisma.InputJsonValue }
                : {}),
            },
          });
          break;
        case "version": {
          await this.lockPlan(tx, input.planId);
          const { action: _, rules, ...data } = input;
          void _;
          await this.validatePlanVersionPayload(tx, input.planId, data);
          result = await tx.planVersion.create({
            data: {
              ...data,
              rules: rules as Prisma.InputJsonValue,
              effectiveFrom: now,
            },
          });
          break;
        }
        case "updateVersion": {
          const existing = await tx.planVersion.findUnique({
            where: { id: input.id },
          });
          if (!existing) {
            throw new NotFoundException({ code: "PLAN_VERSION_NOT_FOUND" });
          }
          if (existing.publishedAt) {
            throw new ConflictException({ code: "VERSION_NOT_DRAFT" });
          }
          await this.validatePlanVersionPayload(
            tx,
            existing.planId,
            {
              creditGrants: input.creditGrants ?? existing.creditGrants,
              trialCreditGrants:
                input.trialCreditGrants ?? existing.trialCreditGrants,
              quotas: input.quotas ?? existing.quotas,
              limits: input.limits ?? existing.limits,
              entitlements: input.entitlements ?? existing.entitlements,
              requiresBasePlanId:
                input.requiresBasePlanId !== undefined
                  ? input.requiresBasePlanId
                  : existing.requiresBasePlanId,
            },
            existing,
          );
          result = await tx.planVersion.update({
            where: { id: input.id },
            data: {
              ...(input.creditGrants !== undefined
                ? { creditGrants: input.creditGrants }
                : {}),
              ...(input.trialCreditGrants !== undefined
                ? { trialCreditGrants: input.trialCreditGrants }
                : {}),
              ...(input.quotas !== undefined ? { quotas: input.quotas } : {}),
              ...(input.limits !== undefined ? { limits: input.limits } : {}),
              ...(input.entitlements !== undefined
                ? { entitlements: input.entitlements }
                : {}),
              ...(input.rules !== undefined
                ? { rules: input.rules as Prisma.InputJsonValue }
                : {}),
              ...(input.requiresBasePlanId !== undefined
                ? { requiresBasePlanId: input.requiresBasePlanId }
                : {}),
              ...(input.creditGrantInterval !== undefined
                ? { creditGrantInterval: input.creditGrantInterval }
                : {}),
              ...(input.creditGrantIntervalCount !== undefined
                ? { creditGrantIntervalCount: input.creditGrantIntervalCount }
                : {}),
            },
          });
          break;
        }
        case "offer":
          result = await tx.offer.create({
            data: {
              planVersionId: input.planVersionId,
              source: input.source,
              interval: input.interval,
              intervalCount: input.intervalCount,
              trialDays: input.trialDays,
              externalPriceId: input.externalPriceId ?? null,
              amountMicros: BigInt(input.amountMicros),
              currency: input.currency,
              region: input.region ?? null,
              isActive: input.isActive,
            },
          });
          break;
        case "updateOffer": {
          if (input.isActive !== undefined) {
            const previous = await tx.offer.findUnique({
              where: { id: input.id },
              select: { id: true, isActive: true },
            });
            if (previous) before = buildCatalogAuditSnapshot(previous);
          }
          result = await tx.offer.update({
            where: {
              id: input.id,
              ...(input.expectedLifecycleValue === undefined
                ? {}
                : { isActive: input.expectedLifecycleValue }),
            },
            data: {
              ...(input.source !== undefined ? { source: input.source } : {}),
              ...(input.interval !== undefined
                ? { interval: input.interval }
                : {}),
              ...(input.intervalCount !== undefined
                ? { intervalCount: input.intervalCount }
                : {}),
              ...(input.trialDays !== undefined
                ? { trialDays: input.trialDays }
                : {}),
              ...(input.externalPriceId !== undefined
                ? { externalPriceId: input.externalPriceId }
                : {}),
              ...(input.amountMicros !== undefined
                ? { amountMicros: BigInt(input.amountMicros) }
                : {}),
              ...(input.currency !== undefined
                ? { currency: input.currency }
                : {}),
              ...(input.region !== undefined ? { region: input.region } : {}),
              ...(input.isActive !== undefined
                ? { isActive: input.isActive }
                : {}),
            },
          });
          break;
        }
        case "creditPackOffer":
          result = await tx.creditPackOffer.create({
            data: {
              creditPackId: input.creditPackId,
              source: input.source,
              externalPriceId: input.externalPriceId ?? null,
              amountMicros: BigInt(input.amountMicros),
              currency: input.currency,
              region: input.region ?? null,
              isActive: input.isActive,
            },
          });
          break;
        case "updateCreditPackOffer": {
          if (input.isActive !== undefined) {
            const previous = await tx.creditPackOffer.findUnique({
              where: { id: input.id },
              select: { id: true, isActive: true },
            });
            if (previous) before = buildCatalogAuditSnapshot(previous);
          }
          result = await tx.creditPackOffer.update({
            where: {
              id: input.id,
              ...(input.expectedLifecycleValue === undefined
                ? {}
                : { isActive: input.expectedLifecycleValue }),
            },
            data: {
              ...(input.externalPriceId !== undefined
                ? { externalPriceId: input.externalPriceId }
                : {}),
              ...(input.amountMicros !== undefined
                ? { amountMicros: BigInt(input.amountMicros) }
                : {}),
              ...(input.currency !== undefined
                ? { currency: input.currency }
                : {}),
              ...(input.region !== undefined ? { region: input.region } : {}),
              ...(input.isActive !== undefined
                ? { isActive: input.isActive }
                : {}),
            },
          });
          break;
        }
        case "key": {
          secret = formatPrefixedApiKey(
            "product",
            randomBytes(32).toString("base64url"),
          );
          result = await tx.productApiKey.create({
            data: {
              productId: input.productId,
              name: input.name,
              scopes: Array.from(new Set(input.scopes)),
              expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
              prefix: secret.slice(0, 16),
              keyHash: createHash("sha256").update(secret).digest("hex"),
            },
          });
          break;
        }
        case "revokeKey": {
          const updatedKey = await tx.productApiKey.update({
            where: { id: input.id },
            data: { status: "revoked", revokedAt: now },
          });
          result = updatedKey;
          invalidation = {
            scope: "product_api_key",
            keyHash: updatedKey.keyHash,
            productId: updatedKey.productId,
          };
          break;
        }
        case "updateProduct": {
          if (input.status !== undefined) {
            const previous = await tx.product.findUnique({
              where: { id: input.id },
              select: { id: true, status: true },
            });
            if (previous) before = buildCatalogAuditSnapshot(previous);
          }
          const defaultPlanId = input.settings?.defaultPlanId;
          if (typeof defaultPlanId === "string") {
            if (!id.safeParse(defaultPlanId).success)
              throw new BadRequestException({ code: "INVALID_REQUEST" });
            await this.lockPlan(tx, defaultPlanId);
            const plan = await tx.plan.findUnique({
              where: { id: defaultPlanId },
            });
            if (!plan) throw new NotFoundException({ code: "PLAN_NOT_FOUND" });
            if (plan.visibility === "archived")
              throw new ConflictException({ code: "PLAN_ARCHIVED" });
          }
          result = await tx.product.update({
            where: { id: input.id, status: input.expectedLifecycleValue },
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
          if (input.status) {
            invalidation = {
              scope: "product_api_key",
              productId: input.id,
            };
          }
          break;
        }
        case "updatePlan": {
          if (input.visibility !== undefined) {
            const previous = await tx.plan.findUnique({
              where: { id: input.id },
              select: { id: true, visibility: true },
            });
            if (previous) before = buildCatalogAuditSnapshot(previous);
          }
          await this.lockPlan(tx, input.id);
          const current = await tx.plan.findUnique({
            where: { id: input.id },
            select: {
              kind: true,
              productScope: true,
              versions: {
                where: { publishedAt: { not: null } },
                select: { id: true },
                take: 1,
              },
            },
          });
          if (!current) {
            throw new NotFoundException({ code: "PLAN_NOT_FOUND" });
          }
          if (input.visibility === "archived") {
            await this.requirePlanIsNotDefault(tx, input.id);
          }
          const hasPublishedVersions = current.versions.length > 0;
          const kindChanged =
            input.kind !== undefined && input.kind !== current.kind;
          const scopeChanged =
            input.productScope !== undefined &&
            (() => {
              const prev = new Set(current.productScope);
              const next = new Set(input.productScope);
              return (
                prev.size !== next.size || [...next].some((c) => !prev.has(c))
              );
            })();
          if (hasPublishedVersions && (kindChanged || scopeChanged)) {
            throw new BadRequestException({
              code: "PLAN_PUBLISHED_IMMUTABLE_FIELDS",
            });
          }
          result = await tx.plan.update({
            where: { id: input.id, visibility: input.expectedLifecycleValue },
            data: {
              ...(input.name ? { name: input.name } : {}),
              ...(kindChanged ? { kind: input.kind } : {}),
              ...(!hasPublishedVersions && input.productScope
                ? { productScope: input.productScope }
                : {}),
              ...(input.visibility !== undefined
                ? { visibility: input.visibility }
                : {}),
              ...(input.sortOrder !== undefined
                ? { sortOrder: input.sortOrder }
                : {}),
              ...(input.display !== undefined
                ? { display: input.display as Prisma.InputJsonValue }
                : {}),
            },
          });
          break;
        }
        case "updateFeature": {
          if (input.status !== undefined) {
            const previous = await tx.productFeature.findUnique({
              where: { id: input.id },
              select: { id: true, status: true },
            });
            if (previous) before = buildCatalogAuditSnapshot(previous);
          }
          const current = await tx.productFeature.findUnique({
            where: { id: input.id },
            select: {
              productId: true,
              pricing: true,
              defaultModelId: true,
              requires: true,
            },
          });
          if (!current) {
            throw new NotFoundException({ code: "FEATURE_NOT_FOUND" });
          }
          if (input.requires && Object.keys(input.requires).length > 0) {
            await this.validateRequires(
              tx,
              current.productId,
              input.requires,
              current.requires,
            );
          }
          const nextPricing = input.pricing ?? current.pricing;
          if (input.defaultModelId) {
            if (nextPricing !== "metered") {
              throw new BadRequestException({
                code: "INVALID_DEFAULT_MODEL",
              });
            }
            const linked = await tx.productAiModel.findUnique({
              where: {
                productId_modelId: {
                  productId: current.productId,
                  modelId: input.defaultModelId,
                },
              },
              include: { aiModel: true },
            });
            if (
              !linked ||
              !linked.isActive ||
              linked.aiModel.status === "disabled"
            ) {
              throw new BadRequestException({
                code: "INVALID_DEFAULT_MODEL",
              });
            }
          }
          const nextDefaultModelId =
            nextPricing !== "metered"
              ? null
              : input.defaultModelId !== undefined
                ? input.defaultModelId
                : undefined;
          result = await tx.productFeature.update({
            where: { id: input.id, status: input.expectedLifecycleValue },
            data: {
              ...(input.pricing ? { pricing: input.pricing } : {}),
              ...(input.status ? { status: input.status } : {}),
              ...(input.requires !== undefined
                ? { requires: input.requires as Prisma.InputJsonValue }
                : {}),
              ...(nextDefaultModelId !== undefined
                ? { defaultModelId: nextDefaultModelId }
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
        }
        case "updateCreditPack": {
          if (input.visibility !== undefined) {
            const previous = await tx.creditPack.findUnique({
              where: { id: input.id },
              select: { id: true, visibility: true },
            });
            if (previous) before = buildCatalogAuditSnapshot(previous);
          }
          result = await tx.creditPack.update({
            where: { id: input.id, visibility: input.expectedLifecycleValue },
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
        }
        case "updateQuotaKey": {
          if (input.deprecated !== undefined) {
            const previous = await tx.productQuotaKey.findUnique({
              where: { id: input.id },
              select: { id: true, deprecatedAt: true },
            });
            if (previous) before = buildCatalogAuditSnapshot(previous);
          }
          result = await tx.productQuotaKey.update({
            where: { id: input.id },
            data: {
              ...(input.deprecated !== undefined
                ? { deprecatedAt: input.deprecated ? now : null }
                : {}),
              ...(input.overPolicy !== undefined
                ? { overPolicy: input.overPolicy as Prisma.InputJsonValue }
                : {}),
            },
          });
          break;
        }
        case "updateWebhookEndpoint": {
          if (input.status !== undefined) {
            const previous = await tx.productWebhookEndpoint.findUnique({
              where: { id: input.id },
              select: { id: true, status: true },
            });
            if (previous) before = buildCatalogAuditSnapshot(previous);
          }
          if (input.url !== undefined) {
            try {
              validateWebhookUrl(input.url);
            } catch (error) {
              if (error instanceof WebhookUrlError) {
                throw new BadRequestException({ code: error.code });
              }
              throw error;
            }
          }
          const events =
            input.events !== undefined ? [...new Set(input.events)] : undefined;
          result = await tx.productWebhookEndpoint.update({
            where: { id: input.id, status: input.expectedLifecycleValue },
            data: {
              ...(input.url !== undefined ? { url: input.url } : {}),
              ...(events !== undefined ? { events } : {}),
              ...(input.status !== undefined ? { status: input.status } : {}),
            },
          });
          break;
        }
        case "updateAiModel": {
          if (input.status !== undefined) {
            const previous = await tx.aiModel.findUnique({
              where: { id: input.id },
              select: { id: true, status: true },
            });
            if (previous) before = buildCatalogAuditSnapshot(previous);
          }
          const current = await tx.aiModel.findUnique({
            where: { id: input.id },
            include: {
              _count: {
                select: {
                  priceVersions: true,
                  holds: true,
                  products: true,
                  features: true,
                },
              },
            },
          });
          if (!current) {
            throw new NotFoundException({ code: "MODEL_NOT_FOUND" });
          }
          const identityChanged =
            (input.provider !== undefined &&
              input.provider !== current.provider) ||
            (input.model !== undefined && input.model !== current.model) ||
            (input.variant !== undefined &&
              input.variant !== current.variant) ||
            (input.kind !== undefined && input.kind !== current.kind);
          if (
            identityChanged &&
            (current._count.priceVersions > 0 ||
              current._count.holds > 0 ||
              current._count.products > 0 ||
              current._count.features > 0)
          ) {
            throw new ConflictException({ code: "MODEL_IN_USE" });
          }
          if (input.status === "disabled" && current._count.features > 0) {
            throw new ConflictException({ code: "MODEL_IS_DEFAULT" });
          }
          if (input.status === "active")
            await this.validateActiveModelPrice(tx, input.id, now);
          result = await tx.aiModel.update({
            where: { id: input.id, status: input.expectedLifecycleValue },
            data: {
              ...(input.provider ? { provider: input.provider } : {}),
              ...(input.model ? { model: input.model } : {}),
              ...(input.variant ? { variant: input.variant } : {}),
              ...(input.kind ? { kind: input.kind } : {}),
              ...(input.status ? { status: input.status } : {}),
              ...(input.displayName !== undefined
                ? { displayName: input.displayName || null }
                : {}),
              capabilities: parseModelCapabilities(
                input.kind ?? aiModelKindSchema.parse(current.kind),
                input,
                input.kind === undefined || input.kind === current.kind
                  ? current.capabilities
                  : {},
              ),
            },
          });
          break;
        }
        case "updateProductAiModel": {
          if (input.isActive === true)
            await this.validateActiveModelPrice(tx, input.modelId, now);
          if (input.requires && Object.keys(input.requires).length > 0) {
            const existing = await tx.productAiModel.findUnique({
              where: {
                productId_modelId: {
                  productId: input.productId,
                  modelId: input.modelId,
                },
              },
              select: { requires: true },
            });
            await this.validateRequires(
              tx,
              input.productId,
              input.requires,
              existing?.requires,
            );
          }
          await tx.productAiModel.update({
            where: {
              productId_modelId: {
                productId: input.productId,
                modelId: input.modelId,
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
          if (input.isActive === false) {
            await tx.productFeature.updateMany({
              where: {
                productId: input.productId,
                defaultModelId: input.modelId,
              },
              data: { defaultModelId: null },
            });
          }
          result = { id: `${input.productId}_${input.modelId}` };
          break;
        }
        case "updateKey": {
          const existing = await tx.productApiKey.findUnique({
            where: { id: input.id },
          });
          if (!existing) throw new NotFoundException({ code: "KEY_NOT_FOUND" });
          if (existing.status !== "active" || existing.revokedAt) {
            throw new ConflictException({ code: "KEY_REVOKED" });
          }
          const updatedKey = await tx.productApiKey.update({
            where: { id: input.id },
            data: {
              ...(input.name ? { name: input.name } : {}),
              ...(input.scopes
                ? { scopes: Array.from(new Set(input.scopes)) }
                : {}),
              ...(input.expiresAt !== undefined
                ? {
                    expiresAt: input.expiresAt
                      ? new Date(input.expiresAt)
                      : null,
                  }
                : {}),
            },
          });
          result = updatedKey;
          invalidation = {
            scope: "product_api_key",
            keyHash: updatedKey.keyHash,
            productId: updatedKey.productId,
          };
          break;
        }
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
        case "updateMarkup": {
          const existing = await tx.markupPolicyVersion.findUnique({
            where: { id: input.id },
          });
          if (!existing) {
            throw new NotFoundException({ code: "MARKUP_NOT_FOUND" });
          }
          if (existing.publishedAt) {
            throw new ConflictException({ code: "PUBLISHED_IMMUTABLE" });
          }
          result = await tx.markupPolicyVersion.update({
            where: { id: input.id },
            data: {
              ...(input.tiers !== undefined ? { tiers: input.tiers } : {}),
              ...(input.minChargeMilli !== undefined
                ? { minChargeMilli: BigInt(input.minChargeMilli) }
                : {}),
              ...(input.effectiveFrom !== undefined
                ? { effectiveFrom: new Date(input.effectiveFrom) }
                : {}),
            },
          });
          break;
        }
        case "delete": {
          if (input.target === "productAiModel") {
            if (!input.productId || !input.modelId) {
              throw new BadRequestException({ code: "INVALID_REQUEST" });
            }
            const [holdCount, usageEventCount] = await Promise.all([
              tx.creditHold.count({
                where: {
                  productId: input.productId,
                  modelId: input.modelId,
                },
              }),
              tx.usageEvent.count({
                where: {
                  productId: input.productId,
                  modelId: input.modelId,
                },
              }),
            ]);
            if (holdCount > 0 || usageEventCount > 0) {
              throw new ConflictException({ code: "PRODUCT_MODEL_IN_USE" });
            }
            await tx.productFeature.updateMany({
              where: {
                productId: input.productId,
                defaultModelId: input.modelId,
              },
              data: { defaultModelId: null },
            });
            await tx.productAiModel.delete({
              where: {
                productId_modelId: {
                  productId: input.productId,
                  modelId: input.modelId,
                },
              },
            });
            result = { id: `${input.productId}_${input.modelId}` };
            before = { productId: input.productId, modelId: input.modelId };
          } else {
            if (!input.id) {
              throw new BadRequestException({ code: "INVALID_REQUEST" });
            }
            const targetId = input.id;
            switch (input.target) {
              case "product":
                if (
                  await tx.usageEvent.findFirst({
                    where: { productId: targetId },
                    select: { id: true },
                  })
                )
                  throw new ConflictException({
                    code: "CATALOG_ENTITY_IN_USE",
                  });
                result = await tx.product.delete({ where: { id: targetId } });
                break;
              case "plan":
                await this.lockPlan(tx, targetId);
                await this.requirePlanIsNotDefault(tx, targetId);
                if (
                  await tx.planVersion.findFirst({
                    where: { planId: targetId, publishedAt: { not: null } },
                    select: { id: true },
                  })
                )
                  throw new ConflictException({
                    code: "PUBLISHED_IMMUTABLE",
                  });
                result = await tx.plan.delete({ where: { id: targetId } });
                break;
              case "feature": {
                const feature = await tx.productFeature.findUniqueOrThrow({
                  where: { id: targetId },
                  select: {
                    key: true,
                    productId: true,
                    product: { select: { code: true } },
                  },
                });
                const usage = await tx.usageEvent.findFirst({
                  where: { featureId: targetId },
                  select: { id: true },
                });
                const plan = await tx.planVersion.findFirst({
                  where: {
                    limits: {
                      path: [feature.product.code],
                      array_contains: [{ feature: feature.key }],
                    },
                  },
                  select: { id: true },
                });
                const override = await tx.limitOverride.findFirst({
                  where: {
                    productId: feature.productId,
                    rule: { path: ["feature"], equals: feature.key },
                  },
                  select: { id: true },
                });
                if (usage || plan || override)
                  throw new ConflictException({
                    code: "CATALOG_ENTITY_IN_USE",
                  });
                result = await tx.productFeature.delete({
                  where: { id: targetId },
                });
                break;
              }
              case "aiModel": {
                const existingModel = await tx.aiModel.findUnique({
                  where: { id: targetId },
                  select: { id: true },
                });
                if (!existingModel) {
                  throw new NotFoundException({ code: "MODEL_NOT_FOUND" });
                }
                const [
                  priceVersionCount,
                  productLinkCount,
                  featureDefaultCount,
                  holdCount,
                  usageEventCount,
                ] = await Promise.all([
                  tx.modelPriceVersion.count({
                    where: { modelId: targetId },
                  }),
                  tx.productAiModel.count({ where: { modelId: targetId } }),
                  tx.productFeature.count({
                    where: { defaultModelId: targetId },
                  }),
                  tx.creditHold.count({ where: { modelId: targetId } }),
                  tx.usageEvent.count({ where: { modelId: targetId } }),
                ]);
                if (
                  priceVersionCount > 0 ||
                  productLinkCount > 0 ||
                  featureDefaultCount > 0 ||
                  holdCount > 0 ||
                  usageEventCount > 0
                ) {
                  throw new ConflictException({ code: "MODEL_IN_USE" });
                }
                result = await tx.aiModel.delete({
                  where: { id: targetId },
                });
                break;
              }
              case "price": {
                const existing = await tx.featurePrice.findUnique({
                  where: { id: targetId },
                  select: { publishedAt: true },
                });
                if (existing?.publishedAt)
                  throw new ConflictException({
                    code: "PUBLISHED_IMMUTABLE",
                  });
                result = await tx.featurePrice.delete({
                  where: { id: targetId },
                });
                break;
              }
              case "rate": {
                const existing = await tx.creditRateVersion.findUnique({
                  where: { id: targetId },
                  select: { publishedAt: true },
                });
                if (existing?.publishedAt)
                  throw new ConflictException({
                    code: "PUBLISHED_IMMUTABLE",
                  });
                result = await tx.creditRateVersion.delete({
                  where: { id: targetId },
                });
                break;
              }
              case "markup": {
                const existing = await tx.markupPolicyVersion.findUnique({
                  where: { id: targetId },
                });
                if (existing?.publishedAt) {
                  throw new ConflictException({
                    code: "PUBLISHED_IMMUTABLE",
                  });
                }
                result = await tx.markupPolicyVersion.delete({
                  where: { id: targetId },
                });
                break;
              }
              case "modelPrice": {
                const existing = await tx.modelPriceVersion.findUnique({
                  where: { id: targetId },
                  select: { publishedAt: true },
                });
                if (existing?.publishedAt)
                  throw new ConflictException({
                    code: "PUBLISHED_IMMUTABLE",
                  });
                result = await tx.modelPriceVersion.delete({
                  where: { id: targetId },
                });
                break;
              }
              case "version": {
                const existing = await tx.planVersion.findUnique({
                  where: { id: targetId },
                  select: { publishedAt: true },
                });
                if (existing?.publishedAt)
                  throw new ConflictException({
                    code: "PUBLISHED_IMMUTABLE",
                  });
                result = await tx.planVersion.delete({
                  where: { id: targetId },
                });
                break;
              }
              case "offer":
                result = await tx.offer.delete({
                  where: { id: targetId },
                });
                break;
              case "creditPackOffer":
                result = await tx.creditPackOffer.delete({
                  where: { id: targetId },
                });
                break;
              case "limitPolicy":
                result = await tx.limitPolicy.delete({
                  where: { id: targetId },
                });
                break;
              case "entitlementKey": {
                const existing = await tx.productEntitlementKey.findUnique({
                  where: { id: targetId },
                  include: { product: { select: { code: true } } },
                });
                if (!existing) {
                  throw new NotFoundException({ code: "NOT_FOUND" });
                }
                const [features, models, versions, overrideCount] =
                  await Promise.all([
                    tx.productFeature.findMany({
                      where: { productId: existing.productId },
                      select: { requires: true },
                    }),
                    tx.productAiModel.findMany({
                      where: { productId: existing.productId },
                      select: { requires: true },
                    }),
                    tx.planVersion.findMany({
                      where: {
                        plan: {
                          productScope: { has: existing.product.code },
                        },
                      },
                      select: { entitlements: true },
                    }),
                    tx.entitlementOverride.count({
                      where: {
                        productId: existing.productId,
                        key: existing.key,
                        revokedAt: null,
                      },
                    }),
                  ]);
                const hasKey = (obj: unknown, key: string) =>
                  Boolean(
                    obj &&
                    typeof obj === "object" &&
                    !Array.isArray(obj) &&
                    Object.prototype.hasOwnProperty.call(obj, key),
                  );
                const usedInFeatures = features.some((f) =>
                  hasKey(f.requires, existing.key),
                );
                const usedInModels = models.some((m) =>
                  hasKey(m.requires, existing.key),
                );
                const usedInVersions = versions.some((v) => {
                  if (
                    !v.entitlements ||
                    typeof v.entitlements !== "object" ||
                    Array.isArray(v.entitlements)
                  ) {
                    return false;
                  }
                  const productEnts = (
                    v.entitlements as Record<string, unknown>
                  )[existing.product.code];
                  return hasKey(productEnts, existing.key);
                });
                if (
                  usedInFeatures ||
                  usedInModels ||
                  usedInVersions ||
                  overrideCount > 0
                ) {
                  throw new ConflictException({
                    code: "ENTITLEMENT_KEY_IN_USE",
                  });
                }
                result = await tx.productEntitlementKey.delete({
                  where: { id: targetId },
                });
                break;
              }
              case "creditPack":
                result = await tx.creditPack.delete({
                  where: { id: targetId },
                });
                break;
              case "webhookEndpoint": {
                const deliveryCount = await tx.outboxDelivery.count({
                  where: { endpointId: targetId },
                });
                if (deliveryCount > 0) {
                  throw new ConflictException({
                    code: "WEBHOOK_ENDPOINT_HAS_DELIVERIES",
                  });
                }
                result = await tx.productWebhookEndpoint.delete({
                  where: { id: targetId },
                });
                break;
              }
              default:
                throw new BadRequestException({ code: "INVALID_TARGET" });
            }
          }
          before ??= buildCatalogAuditSnapshot(result);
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
            input.action === "delete" || input.action === "publish"
              ? input.target
              : undefined,
          ),
          targetId: result.id,
          before,
          after: buildAuditAfterSummary(
            input as unknown as Record<string, unknown>,
            result.id,
          ) as Prisma.InputJsonValue,
        },
      });
      return { id: result.id, ...(secret ? { secret } : {}) };
    });
    const response = await operation.catch((error: unknown) => {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2025" &&
        "expectedLifecycleValue" in input &&
        input.expectedLifecycleValue !== undefined
      )
        throw new ConflictException({ code: "LIFECYCLE_STATE_CHANGED" });
      if (
        input.action === "delete" &&
        error instanceof Prisma.PrismaClientKnownRequestError
      ) {
        if (error.code === "P2003" || error.code === "P2004")
          throw new ConflictException({ code: "CATALOG_ENTITY_IN_USE" });
        if (error.code === "P2025")
          throw new NotFoundException({ code: "NOT_FOUND" });
      }
      throw error;
    });
    if (invalidation) {
      await this.apiKeyInvalidation?.publish(invalidation);
    }
    return response;
  }

  private async validateRequires(
    tx: Prisma.TransactionClient,
    productId: string,
    requires: Record<string, unknown>,
    previous?: unknown,
  ) {
    const keys = await tx.productEntitlementKey.findMany({
      where: { productId },
    });
    const byKey = new Map(keys.map((k) => [k.key, k] as const));
    for (const [k, v] of Object.entries(requires)) {
      const def = byKey.get(k);
      if (!def) {
        throw new BadRequestException({ code: "INVALID_REQUIRES_KEY" });
      }
      if (def.deprecatedAt && !isDeepStrictEqual(v, toRecord(previous)?.[k]))
        throw new BadRequestException({ code: "RETIRED_CATALOG_KEY" });
      if (def.type === "bool" && typeof v !== "boolean") {
        throw new BadRequestException({ code: "INVALID_REQUIRES_VALUE" });
      }
      if (
        def.type === "int" &&
        (typeof v !== "number" || !Number.isInteger(v))
      ) {
        throw new BadRequestException({ code: "INVALID_REQUIRES_VALUE" });
      }
      if (
        def.type === "enum" &&
        (typeof v !== "string" || !def.enumValues.includes(v))
      ) {
        throw new BadRequestException({ code: "INVALID_REQUIRES_VALUE" });
      }
    }
  }

  private async validateActiveModelPrice(
    tx: Prisma.TransactionClient,
    modelId: string,
    at: Date,
  ) {
    const price = await tx.modelPriceVersion.findFirst({
      where: {
        modelId,
        publishedAt: { not: null },
        effectiveFrom: { lte: at },
      },
      orderBy: [{ effectiveFrom: "desc" }, { version: "desc" }],
      include: { aiModel: true, items: true },
    });
    if (price) validateModelPrice(price.aiModel, price.items);
  }

  private async requirePlanIsNotDefault(
    tx: Prisma.TransactionClient,
    planId: string,
  ) {
    const product = await tx.product.findFirst({
      where: { settings: { path: ["defaultPlanId"], equals: planId } },
      select: { id: true },
    });
    if (product) throw new ConflictException({ code: "PLAN_IS_DEFAULT" });
  }

  private async lockPlan(tx: Prisma.TransactionClient, planId: string) {
    await tx.$queryRaw`SELECT "id" FROM "Plan" WHERE "id" = ${planId}::uuid FOR UPDATE`;
  }

  private async validatePlanVersionPayload(
    tx: Prisma.TransactionClient,
    planId: string,
    payload: {
      creditGrants?: unknown;
      trialCreditGrants?: unknown;
      quotas?: unknown;
      limits?: unknown;
      entitlements?: unknown;
      requiresBasePlanId?: string | null;
    },
    previous?: { entitlements: unknown; quotas: unknown },
  ) {
    const plan = await tx.plan.findUnique({
      where: { id: planId },
      select: { productScope: true, kind: true },
    });
    if (!plan) throw new NotFoundException({ code: "PLAN_NOT_FOUND" });
    const scopeSet = new Set(plan.productScope);

    if (payload.requiresBasePlanId) {
      if (plan.kind !== "addon" || payload.requiresBasePlanId === planId) {
        throw new BadRequestException({ code: "INVALID_BASE_PLAN" });
      }
      const basePlan = await tx.plan.findUnique({
        where: { id: payload.requiresBasePlanId },
        select: { id: true, kind: true, productScope: true },
      });
      if (
        !basePlan ||
        basePlan.kind !== "base" ||
        !basePlan.productScope.some((code) => scopeSet.has(code))
      ) {
        throw new BadRequestException({ code: "INVALID_BASE_PLAN" });
      }
    }

    const checkScopeKeys = (record: unknown) => {
      if (!record || typeof record !== "object" || Array.isArray(record))
        return;
      for (const productCode of Object.keys(
        record as Record<string, unknown>,
      )) {
        if (!scopeSet.has(productCode)) {
          throw new BadRequestException({
            code: "PLAN_VERSION_PRODUCT_OUT_OF_SCOPE",
          });
        }
      }
    };

    checkScopeKeys(payload.creditGrants);
    checkScopeKeys(payload.trialCreditGrants);
    checkScopeKeys(payload.quotas);
    checkScopeKeys(payload.limits);
    checkScopeKeys(payload.entitlements);

    if (
      payload.limits &&
      typeof payload.limits === "object" &&
      !Array.isArray(payload.limits)
    ) {
      for (const rules of Object.values(
        payload.limits as Record<string, unknown>,
      )) {
        if (!Array.isArray(rules)) continue;
        const seen = new Set<string>();
        for (const rule of rules as Array<Record<string, unknown>>) {
          const ruleKey = JSON.stringify([
            rule.scope,
            rule.window,
            rule.meter,
            rule.feature ?? null,
          ]);
          if (seen.has(ruleKey)) {
            throw new BadRequestException({ code: "DUPLICATE_LIMIT_RULE" });
          }
          seen.add(ruleKey);
        }
      }
    }

    for (const [keyType, next, prior] of [
      ["entitlement", payload.entitlements, previous?.entitlements],
      ["quota", payload.quotas, previous?.quotas],
    ] as const) {
      const scoped = toRecord(next);
      if (!scoped || Object.keys(scoped).length === 0) continue;
      const previousScoped = toRecord(prior);
      const where = {
        deprecatedAt: { not: null },
        product: { code: { in: Object.keys(scoped) } },
      };
      const select = {
        key: true,
        product: { select: { code: true } },
      } as const;
      const retired =
        keyType === "entitlement"
          ? await tx.productEntitlementKey.findMany({ where, select })
          : await tx.productQuotaKey.findMany({ where, select });
      for (const { key, product } of retired) {
        const value = toRecord(scoped[product.code])?.[key];
        if (
          value !== undefined &&
          !isDeepStrictEqual(
            value,
            toRecord(previousScoped?.[product.code])?.[key],
          )
        ) {
          throw new BadRequestException({ code: "RETIRED_CATALOG_KEY" });
        }
      }
    }

    if (
      payload.entitlements &&
      typeof payload.entitlements === "object" &&
      !Array.isArray(payload.entitlements)
    ) {
      const products = await tx.product.findMany({
        where: { code: { in: plan.productScope } },
        select: { id: true, code: true },
      });
      const productByCode = new Map(products.map((p) => [p.code, p.id]));
      for (const [productCode, values] of Object.entries(
        payload.entitlements as Record<string, unknown>,
      )) {
        const productId = productByCode.get(productCode);
        if (
          !productId ||
          !values ||
          typeof values !== "object" ||
          Array.isArray(values)
        )
          continue;
        const keys = await tx.productEntitlementKey.findMany({
          where: { productId },
        });
        const byKey = new Map(keys.map((k) => [k.key, k] as const));
        for (const [k, v] of Object.entries(
          values as Record<string, unknown>,
        )) {
          const def = byKey.get(k);
          if (!def) {
            throw new BadRequestException({
              code: "UNKNOWN_ENTITLEMENT_KEY",
            });
          }
          if (def.type === "bool" && typeof v !== "boolean") {
            throw new BadRequestException({
              code: "INVALID_ENTITLEMENT_VALUE",
            });
          }
          if (
            def.type === "int" &&
            (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0)
          ) {
            throw new BadRequestException({
              code: "INVALID_ENTITLEMENT_VALUE",
            });
          }
          if (
            def.type === "enum" &&
            (typeof v !== "string" || !def.enumValues.includes(v))
          ) {
            throw new BadRequestException({
              code: "INVALID_ENTITLEMENT_VALUE",
            });
          }
        }
      }
    }
  }
}
