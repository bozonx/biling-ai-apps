import { z } from "zod";
export const healthSchema = z.object({
  status: z.literal("ok"),
  service: z.string(),
});
export type Health = z.infer<typeof healthSchema>;

const unsignedInteger = z.string().regex(/^(0|[1-9][0-9]{0,39})$/);
export const estimateRequestSchema = z
  .object({
    costNanoUsd: unsignedInteger,
    creditPriceUsdMicros: unsignedInteger.refine((value) => BigInt(value) > 0n),
  })
  .strict();
export const estimateResponseSchema = z.object({
  creditsMilli: unsignedInteger,
});

export const creditBucketSchema = z.object({
  id: z.uuid(),
  kind: z.string(),
  grantedMilli: unsignedInteger,
  remainingMilli: unsignedInteger,
  expiresAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
});
export type CreditBucketInfo = z.infer<typeof creditBucketSchema>;

export const walletSchema = z.object({
  accountId: z.uuid(),
  productId: z.uuid(),
  balanceMilli: unsignedInteger,
  heldMilli: unsignedInteger,
  availableMilli: unsignedInteger.optional(),
  debtMilli: unsignedInteger,
  buckets: z.array(creditBucketSchema).optional(),
});
export const operationSchema = z.object({
  id: z.uuid(),
  kind: z.string(),
  walletSeq: unsignedInteger,
  balanceAfterMilli: unsignedInteger,
  debtAfterMilli: unsignedInteger,
  createdAt: z.iso.datetime(),
});
export const operationsSchema = z.array(operationSchema);

export const accountProductWalletSchema = z.object({
  productId: z.uuid(),
  productCode: z.string(),
  productName: z.string(),
  balanceMilli: unsignedInteger,
  heldMilli: unsignedInteger,
  debtMilli: unsignedInteger,
});
export type AccountProductWallet = z.infer<typeof accountProductWalletSchema>;

export const accountContextSchema = z.object({
  accountId: z.uuid(),
  productId: z.uuid(),
  email: z.string().nullable().optional(),
  displayName: z.string().nullable().optional(),
  country: z.string().nullable().optional(),
  locale: z.string().optional(),
  status: z.enum(["active", "suspended", "deleted"]).optional(),
  products: z.array(accountProductWalletSchema).optional(),
});
export type AccountContext = z.infer<typeof accountContextSchema>;
export type Wallet = z.infer<typeof walletSchema>;
export type Operation = z.infer<typeof operationSchema>;

export const mePlanGrantSchema = z.object({
  id: z.uuid(),
  source: z.string(),
  status: z.string(),
  planCode: z.string().nullable(),
  planName: z.string().nullable(),
  startsAt: z.iso.datetime(),
  endsAt: z.iso.datetime().nullable(),
});
export type MePlanGrant = z.infer<typeof mePlanGrantSchema>;

export const meEntitlementsSchema = z.object({
  entitlements: z.record(
    z.string(),
    z.union([z.boolean(), z.number(), z.string()]),
  ),
  planGrants: z.array(mePlanGrantSchema),
});
export type MeEntitlements = z.infer<typeof meEntitlementsSchema>;

export const externalAccountResponseSchema = z.object({
  accountId: z.uuid(),
  identityId: z.uuid(),
  created: z.boolean(),
});
export type ExternalAccountResponse = z.infer<
  typeof externalAccountResponseSchema
>;

export const holdSchema = z.object({
  id: z.uuid(),
  accountId: z.uuid(),
  productId: z.uuid(),
  amountMilli: unsignedInteger,
  committedMilli: unsignedInteger,
  status: z.enum(["open", "committed", "released", "expired"]),
  expiresAt: z.iso.datetime(),
});
export const entitlementsSchema = z.object({
  entitlements: z.record(
    z.string(),
    z.union([z.boolean(), z.number(), z.string()]),
  ),
});
export const usageSchema = z.array(
  z.object({
    id: z.uuid(),
    accountId: z.uuid(),
    productId: z.uuid(),
    creditsChargedMilli: unsignedInteger,
    costNanos: unsignedInteger.optional(),
    costSource: z.string().optional(),
    isLate: z.boolean().optional(),
    modelId: z.uuid().nullable().optional(),
    provider: z.string().nullable().optional(),
    model: z.string().nullable().optional(),
    modelPriceVersionId: z.uuid().nullable().optional(),
    markupPolicyVersionId: z.uuid().nullable().optional(),
    creditRateVersionId: z.uuid().nullable().optional(),
    occurredAt: z.iso.datetime(),
    status: z.string(),
  }),
);

export const AI_MODEL_KINDS = [
  "llm",
  "stt",
  "tts",
  "image",
  "video",
  "mt",
  "embed",
] as const;
export const aiModelKindSchema = z.enum(AI_MODEL_KINDS);
export type AiModelKind = z.infer<typeof aiModelKindSchema>;

export const AI_MODEL_STATUSES = ["active", "deprecated", "disabled"] as const;
export const aiModelStatusSchema = z.enum(AI_MODEL_STATUSES);
export type AiModelStatus = z.infer<typeof aiModelStatusSchema>;

export const AI_MODEL_VARIANTS = [
  "standard",
  "reasoning",
  "batch",
  "flex",
] as const;
export const aiModelVariantSchema = z.enum(AI_MODEL_VARIANTS);
export type AiModelVariant = z.infer<typeof aiModelVariantSchema>;

export type AiProviderCostMode = "price_table" | "provider_cost";

export interface AiProviderSpec {
  id: string;
  costMode: AiProviderCostMode;
  kinds: readonly AiModelKind[];
  variants: readonly AiModelVariant[];
  gatewayKinds: readonly AiModelKind[];
  gatewayVariants: readonly AiModelVariant[];
}

export const AI_PROVIDER_REGISTRY: Record<string, AiProviderSpec> = {
  openai: {
    id: "openai",
    costMode: "price_table",
    kinds: ["llm", "stt", "tts", "image", "video", "embed"],
    variants: ["standard", "reasoning", "batch", "flex"],
    gatewayKinds: ["llm"],
    gatewayVariants: ["standard", "reasoning"],
  },
  anthropic: {
    id: "anthropic",
    costMode: "price_table",
    kinds: ["llm"],
    variants: ["standard", "reasoning", "batch"],
    gatewayKinds: ["llm"],
    gatewayVariants: ["standard", "reasoning"],
  },
  google: {
    id: "google",
    costMode: "price_table",
    kinds: ["llm", "image", "video", "mt", "embed"],
    variants: ["standard", "reasoning", "batch"],
    gatewayKinds: ["llm"],
    gatewayVariants: ["standard", "reasoning"],
  },
  openrouter: {
    id: "openrouter",
    costMode: "provider_cost",
    kinds: ["llm"],
    variants: ["standard", "reasoning"],
    gatewayKinds: ["llm"],
    gatewayVariants: ["standard", "reasoning"],
  },
  deepseek: {
    id: "deepseek",
    costMode: "price_table",
    kinds: ["llm"],
    variants: ["standard", "reasoning"],
    gatewayKinds: ["llm"],
    gatewayVariants: ["standard", "reasoning"],
  },
  groq: {
    id: "groq",
    costMode: "price_table",
    kinds: ["llm", "stt"],
    variants: ["standard", "reasoning", "batch"],
    gatewayKinds: ["llm"],
    gatewayVariants: ["standard", "reasoning"],
  },
  deepgram: {
    id: "deepgram",
    costMode: "price_table",
    kinds: ["stt", "tts"],
    variants: ["standard"],
    gatewayKinds: [],
    gatewayVariants: [],
  },
  deepl: {
    id: "deepl",
    costMode: "price_table",
    kinds: ["mt"],
    variants: ["standard"],
    gatewayKinds: [],
    gatewayVariants: [],
  },
  elevenlabs: {
    id: "elevenlabs",
    costMode: "price_table",
    kinds: ["tts"],
    variants: ["standard"],
    gatewayKinds: [],
    gatewayVariants: [],
  },
  mistral: {
    id: "mistral",
    costMode: "price_table",
    kinds: ["llm"],
    variants: ["standard"],
    gatewayKinds: [],
    gatewayVariants: [],
  },
  cohere: {
    id: "cohere",
    costMode: "price_table",
    kinds: ["embed"],
    variants: ["standard"],
    gatewayKinds: [],
    gatewayVariants: [],
  },
};

export const AI_PROVIDERS = Object.keys(AI_PROVIDER_REGISTRY);

export function getAiProviderCostMode(provider: string): AiProviderCostMode {
  return AI_PROVIDER_REGISTRY[provider]?.costMode ?? "price_table";
}

export function isGatewayModelExecutable(model: {
  provider: string;
  kind: string;
  variant: string;
}): boolean {
  const spec = AI_PROVIDER_REGISTRY[model.provider];
  if (!spec) return false;
  return (
    (spec.gatewayKinds as readonly string[]).includes(model.kind) &&
    (spec.gatewayVariants as readonly string[]).includes(model.variant)
  );
}

export const gatewayCatalogSchema = z.object({
  models: z.array(
    z.object({
      id: z.uuid(),
      provider: z.string(),
      model: z.string(),
      variant: z.string(),
      kind: aiModelKindSchema,
      status: aiModelStatusSchema,
      hasActivePrice: z.boolean(),
    }),
  ),
  features: z.array(
    z.object({
      id: z.uuid(),
      key: z.string(),
      defaultModelId: z.uuid().nullable(),
    }),
  ),
});
export type GatewayCatalog = z.infer<typeof gatewayCatalogSchema>;

export const catalogOfferSchema = z.object({
  id: z.uuid(),
  source: z.enum(["paddle", "polar", "revenuecat", "manual"]),
  interval: z.enum(["day", "week", "month", "year"]),
  intervalCount: z.number().int().min(1),
  trialDays: z.number().int().min(0),
  externalPriceId: z.string().nullable(),
  amountMicros: unsignedInteger,
  currency: z.string().length(3),
  region: z.string().nullable(),
});
export type CatalogOffer = z.infer<typeof catalogOfferSchema>;

export const catalogPlanSchema = z.object({
  id: z.uuid(),
  code: z.string(),
  name: z.string(),
  kind: z.enum(["base", "addon", "bundle"]),
  productScope: z.array(z.string()),
  sortOrder: z.number().int(),
  display: z.record(z.string(), z.unknown()),
  activeVersion: z.object({
    id: z.uuid(),
    version: z.number().int(),
    creditGrantInterval: z.enum(["day", "week", "month", "year"]),
    creditGrantIntervalCount: z.number().int(),
    creditGrants: z.record(z.string(), z.unknown()),
    trialCreditGrants: z.record(z.string(), z.unknown()),
    entitlements: z.record(z.string(), z.unknown()),
    quotas: z.record(z.string(), z.unknown()),
    limits: z.record(z.string(), z.unknown()),
    effectiveFrom: z.iso.datetime(),
    offers: z.array(catalogOfferSchema),
  }),
});
export type CatalogPlan = z.infer<typeof catalogPlanSchema>;

export const catalogPlansSchema = z.object({
  plans: z.array(catalogPlanSchema),
});
export type CatalogPlans = z.infer<typeof catalogPlansSchema>;

export const catalogCreditPackOfferSchema = z.object({
  id: z.uuid(),
  source: z.enum(["paddle", "polar", "revenuecat", "manual"]),
  externalPriceId: z.string().nullable(),
  amountMicros: unsignedInteger,
  currency: z.string().length(3),
  region: z.string().nullable(),
});
export type CatalogCreditPackOffer = z.infer<
  typeof catalogCreditPackOfferSchema
>;

export const catalogCreditPackSchema = z.object({
  id: z.uuid(),
  code: z.string(),
  creditsMilli: unsignedInteger,
  validityDays: z.number().int().min(1),
  display: z.record(z.string(), z.unknown()),
  offers: z.array(catalogCreditPackOfferSchema),
});
export type CatalogCreditPack = z.infer<typeof catalogCreditPackSchema>;

export const catalogCreditPacksSchema = z.object({
  creditPacks: z.array(catalogCreditPackSchema),
});
export type CatalogCreditPacks = z.infer<typeof catalogCreditPacksSchema>;

export const s2sSubscriptionSchema = z.object({
  id: z.uuid(),
  source: z.string(),
  status: z.string(),
  planCode: z.string(),
  planName: z.string(),
  planVersionId: z.uuid(),
  currentPeriodStart: z.iso.datetime(),
  currentPeriodEnd: z.iso.datetime(),
  trialEndsAt: z.iso.datetime().nullable(),
  cancelAtPeriodEnd: z.boolean(),
});
export type S2sSubscription = z.infer<typeof s2sSubscriptionSchema>;

export const s2sSubscriptionsSchema = z.object({
  subscriptions: z.array(s2sSubscriptionSchema),
  planGrants: z.array(mePlanGrantSchema),
});
export type S2sSubscriptions = z.infer<typeof s2sSubscriptionsSchema>;

export const PRODUCT_API_KEY_SCOPES = [
  "catalog:read",
  "wallets:read",
  "entitlements:read",
  "subscriptions:read",
  "usage:read",
  "holds:write",
  "credits:grant",
  "accounts:write",
] as const;
export const productApiKeyScopeSchema = z.enum(PRODUCT_API_KEY_SCOPES);
export type ProductApiKeyScope = z.infer<typeof productApiKeyScopeSchema>;

export const PRODUCT_WEBHOOK_EVENTS = [
  "entitlements.changed",
  "balance.low",
  "subscription.created",
  "subscription.updated",
  "subscription.canceled",
  "quota.over_limit",
  "quota.retention_due",
] as const;
export const productWebhookEventSchema = z.enum(PRODUCT_WEBHOOK_EVENTS);
export type ProductWebhookEvent = z.infer<typeof productWebhookEventSchema>;
