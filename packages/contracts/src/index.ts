import { z } from "zod";
export const healthSchema = z.object({
  status: z.literal("ok"),
  service: z.string(),
});
export type Health = z.infer<typeof healthSchema>;

const unsignedInteger = z.string().regex(/^(0|[1-9][0-9]{0,39})$/);
const signedInteger = z.string().regex(/^-?(0|[1-9][0-9]{0,39})$/);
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
  planQuotaMilli: unsignedInteger.optional(),
  planRemainingMilli: unsignedInteger.optional(),
  extraRemainingMilli: unsignedInteger.optional(),
  extraGrantedMilli: unsignedInteger.optional(),
  buckets: z.array(creditBucketSchema).optional(),
});
export const operationSchema = z.object({
  id: z.uuid(),
  kind: z.string(),
  walletSeq: unsignedInteger,
  deltaMilli: signedInteger.optional(),
  partialUsage: z.boolean().optional(),
  balanceAfterMilli: unsignedInteger,
  debtAfterMilli: unsignedInteger,
  createdAt: z.iso.datetime(),
});
export const operationsSchema = z.array(operationSchema);

export const dailyUsagePointSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  spentMilli: unsignedInteger,
  operationsCount: z.number().int().nonnegative(),
});
export const dailyUsageSchema = z.object({
  days: z.number().int().min(1).max(90),
  totalSpentMilli: unsignedInteger,
  points: z.array(dailyUsagePointSchema),
});
export type DailyUsagePoint = z.infer<typeof dailyUsagePointSchema>;
export type DailyUsage = z.infer<typeof dailyUsageSchema>;

export const accountProductWalletSchema = z.object({
  productId: z.uuid(),
  productCode: z.string(),
  productName: z.string(),
  balanceMilli: unsignedInteger,
  heldMilli: unsignedInteger,
  debtMilli: unsignedInteger,
  planQuotaMilli: unsignedInteger.optional(),
  planRemainingMilli: unsignedInteger.optional(),
  extraRemainingMilli: unsignedInteger.optional(),
  extraGrantedMilli: unsignedInteger.optional(),
  appUrl: z.string().nullable().optional(),
  activePlanName: z.string().nullable().optional(),
  display: z.record(z.string(), z.unknown()).optional(),
});
export type AccountProductWallet = z.infer<typeof accountProductWalletSchema>;

export const accountContextSchema = z.object({
  accountId: z.uuid(),
  productId: z.uuid(),
  email: z.string().nullable().optional(),
  emailVerified: z.boolean().optional(),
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
  planKind: z.enum(["base", "addon", "bundle"]).nullable().optional(),
  productScope: z.array(z.string()).optional(),
  startsAt: z.iso.datetime(),
  endsAt: z.iso.datetime().nullable(),
});
export type MePlanGrant = z.infer<typeof mePlanGrantSchema>;

export const meActiveSubscriptionSchema = z.object({
  id: z.uuid(),
  status: z.string(),
  planCode: z.string(),
  planName: z.string(),
  planKind: z.enum(["base", "addon", "bundle"]),
  productScope: z.array(z.string()),
  currentPeriodEnd: z.iso.datetime(),
  cancelAtPeriodEnd: z.boolean(),
});
export type MeActiveSubscription = z.infer<typeof meActiveSubscriptionSchema>;

export const meEntitlementsSchema = z.object({
  entitlements: z.record(
    z.string(),
    z.union([z.boolean(), z.number(), z.string()]),
  ),
  planGrants: z.array(mePlanGrantSchema),
  subscriptions: z.array(meActiveSubscriptionSchema).optional(),
  productNames: z.record(z.string(), z.string()).optional(),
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

export const calendarLimitWindowSchema = z.enum([
  "minute",
  "hour",
  "day",
  "month",
]);
export const limitMeterSchema = z.enum(["requests", "credits", "cost_nanos"]);
export const limitMaxSchema = z
  .string()
  .regex(/^(0|[1-9][0-9]{0,18})$/)
  .refine(
    (value) =>
      /^(0|[1-9][0-9]{0,18})$/.test(value) &&
      BigInt(value) <= 9223372036854775807n,
  );
const limitId = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
export const limitWindowSchema = z.union([
  z.enum(["minute", "hour", "day", "week", "month"]),
  z.strictObject({
    type: z.enum(["calendar", "subscription", "session"]),
    interval: z.enum(["minute", "hour", "day", "week", "month", "year"]),
    count: z.number().int().min(1).max(120),
  }),
]);
export const limitRuleSchema = z
  .strictObject({
    id: limitId.optional(),
    scope: z.enum(["account", "actor"]),
    window: limitWindowSchema,
    meter: limitMeterSchema,
    max: limitMaxSchema,
    feature: z.string().min(1).max(120).optional(),
    resetWith: limitId.optional(),
    appliesTo: z.enum(["all", "subscription"]).optional(),
    onExhausted: z.enum(["block", "use_purchased"]).optional(),
  })
  .refine(
    (rule) =>
      (!rule.resetWith ||
        (typeof rule.window !== "string" && rule.window.type === "session")) &&
      (rule.onExhausted !== "use_purchased" ||
        rule.appliesTo === "subscription"),
  );

export const planLimitsSchema = z.record(
  z.string(),
  z.array(limitRuleSchema).refine((rules) => {
    const ids = rules.flatMap((rule) => (rule.id ? [rule.id] : []));
    return (
      new Set(ids).size === ids.length &&
      rules.every((rule) => {
        if (!rule.resetWith) return true;
        const parent = rules.find(
          (candidate) => candidate.id === rule.resetWith,
        );
        return (
          parent &&
          parent.scope === rule.scope &&
          !parent.feature &&
          (parent.appliesTo ?? "all") === (rule.appliesTo ?? "all") &&
          (typeof parent.window === "string" ||
            parent.window.type !== "session")
        );
      })
    );
  }),
);

export const limitStatusSchema = z.object({
  limits: z.array(
    z.object({
      id: z.string(),
      scope: z.enum(["deployment", "product", "account", "actor"]),
      meter: limitMeterSchema,
      window: limitWindowSchema,
      resetWith: z.string().optional(),
      feature: z.string().optional(),
      appliesTo: z.enum(["all", "subscription"]),
      onExhausted: z.enum(["block", "use_purchased"]),
      used: unsignedInteger,
      reserved: unsignedInteger,
      max: unsignedInteger,
      remaining: unsignedInteger,
      resetsAt: z.iso.datetime().nullable(),
      blockingReason: z.literal("LIMIT_EXCEEDED").nullable(),
    }),
  ),
  purchasedAvailableMilli: unsignedInteger,
});

export const holdSchema = z.object({
  id: z.uuid(),
  accountId: z.uuid(),
  productId: z.uuid(),
  amountMilli: unsignedInteger,
  committedMilli: unsignedInteger,
  fundingSource: z.enum(["plan", "pack"]).nullable().optional(),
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
    byok: z.boolean().optional(),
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
  "search",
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

export const AI_MODEL_VARIANTS_BY_KIND: Record<
  AiModelKind,
  readonly AiModelVariant[]
> = {
  llm: ["standard", "reasoning", "batch", "flex"],
  embed: ["standard", "batch"],
  stt: ["standard"],
  tts: ["standard"],
  image: ["standard"],
  video: ["standard"],
  mt: ["standard"],
  search: ["standard"],
};

export function getAiModelVariants(
  provider: string,
  kind?: string,
): readonly AiModelVariant[] {
  const providerVariants = getAiProviderSpec(provider)?.variants ?? [
    "standard",
  ];
  if (!kind || !(kind in AI_MODEL_VARIANTS_BY_KIND)) {
    return providerVariants;
  }
  const allowedForKind = AI_MODEL_VARIANTS_BY_KIND[kind as AiModelKind];
  const filtered = providerVariants.filter((v) => allowedForKind.includes(v));
  return filtered.length > 0 ? filtered : ["standard"];
}

export type AiProviderCostMode = "price_table" | "provider_cost";

export const AI_OPERATIONS = {
  "text.generate": { kind: "llm", mode: "sync" },
  "text.stream": { kind: "llm", mode: "stream" },
  "speech.transcribe": { kind: "stt", mode: "sync" },
  "speech.realtime": { kind: "stt", mode: "realtime" },
  "speech.synthesize": { kind: "tts", mode: "sync" },
  "text.translate": { kind: "mt", mode: "sync" },
  "text.embed": { kind: "embed", mode: "sync" },
  "web.search": { kind: "search", mode: "sync" },
  "web.fetch": { kind: "search", mode: "sync" },
  "image.generate": { kind: "image", mode: "sync" },
  "image.edit": { kind: "image", mode: "sync" },
  "video.generate": { kind: "video", mode: "async" },
  "audio.generate": { kind: "tts", mode: "async" },
} as const;

export type AiOperation = keyof typeof AI_OPERATIONS;
const aiOperationSchema = z.enum(Object.keys(AI_OPERATIONS) as AiOperation[]);
const operationCapabilitiesSchema = z.object({
  gatewayOperations: z
    .array(aiOperationSchema)
    .max(Object.keys(AI_OPERATIONS).length)
    .optional(),
});
type OperationModel = {
  provider: string;
  kind: string;
  variant: string;
  capabilities?: unknown;
};
interface ProviderOperation {
  variants: readonly AiModelVariant[];
  estimate?: Readonly<Record<string, string>>;
}
type ProviderOperations = Partial<Record<AiOperation, ProviderOperation>>;

const TEXT_OPERATIONS = {
  "text.generate": { variants: ["standard", "reasoning"] },
  "text.stream": { variants: ["standard", "reasoning"] },
} as const;
const PER_REQUEST = {
  variants: ["standard"],
  estimate: { requests: "1" },
} as const;
const DEEPGRAM_TRANSCRIPTION = {
  variants: ["standard"],
  estimate: { audio_seconds: "120" },
} as const;

export interface AiProviderSpec {
  id: string;
  costMode: AiProviderCostMode;
  kinds: readonly AiModelKind[];
  variants: readonly AiModelVariant[];
  operations: ProviderOperations;
  envKey?: string;
  baseUrl?: string;
  alternateBaseUrl?: { keySuffix: string; url: string };
  healthCheck?: {
    path: string;
    basePath?: string;
    authHeader: string;
    authPrefix?: string;
    headers?: Record<string, string>;
    organizationHeader?: string;
  };
  liteLlm?: { aliases: readonly string[]; modelPrefixes: readonly string[] };
  minimumAudioSeconds?: string;
  endpoints?: { search?: string; fetch?: string; live?: string };
}

export const AI_PROVIDER_REGISTRY: Record<string, AiProviderSpec> = {
  openai: {
    id: "openai",
    envKey: "OPENAI_API_KEY",
    baseUrl: "https://api.openai.com/v1",
    healthCheck: {
      path: "/models",
      authHeader: "Authorization",
      authPrefix: "Bearer ",
      organizationHeader: "OpenAI-Organization",
    },
    liteLlm: {
      aliases: ["openai", "text-completion-openai"],
      modelPrefixes: ["openai"],
    },
    costMode: "price_table",
    kinds: ["llm", "stt", "tts", "image", "video", "embed"],
    variants: ["standard", "reasoning", "batch", "flex"],
    operations: TEXT_OPERATIONS,
  },
  anthropic: {
    id: "anthropic",
    envKey: "ANTHROPIC_API_KEY",
    baseUrl: "https://api.anthropic.com/v1",
    healthCheck: {
      path: "/models",
      authHeader: "x-api-key",
      headers: { "anthropic-version": "2023-06-01" },
    },
    liteLlm: { aliases: ["anthropic"], modelPrefixes: ["anthropic"] },
    costMode: "price_table",
    kinds: ["llm"],
    variants: ["standard", "reasoning", "batch"],
    operations: TEXT_OPERATIONS,
  },
  google: {
    id: "google",
    endpoints: {
      live: "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContent",
    },
    envKey: "GEMINI_API_KEY",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    healthCheck: { path: "/models?pageSize=1", authHeader: "x-goog-api-key" },
    liteLlm: {
      aliases: ["gemini", "google"],
      modelPrefixes: ["gemini", "google"],
    },
    costMode: "price_table",
    kinds: ["llm", "stt", "image", "video", "embed"],
    variants: ["standard", "reasoning", "batch"],
    operations: {
      ...TEXT_OPERATIONS,
      "speech.realtime": {
        variants: ["standard"],
        estimate: { audio_input_tokens: "3840", output_tokens: "512" },
      },
    },
  },
  openrouter: {
    id: "openrouter",
    envKey: "OPENROUTER_API_KEY",
    baseUrl: "https://openrouter.ai/api/v1",
    healthCheck: {
      path: "/auth/key",
      authHeader: "Authorization",
      authPrefix: "Bearer ",
    },
    costMode: "provider_cost",
    kinds: ["llm"],
    variants: ["standard", "reasoning"],
    operations: TEXT_OPERATIONS,
  },
  deepseek: {
    id: "deepseek",
    envKey: "DEEPSEEK_API_KEY",
    baseUrl: "https://api.deepseek.com/v1",
    healthCheck: {
      path: "/models",
      authHeader: "Authorization",
      authPrefix: "Bearer ",
    },
    liteLlm: { aliases: ["deepseek"], modelPrefixes: ["deepseek"] },
    costMode: "price_table",
    kinds: ["llm"],
    variants: ["standard", "reasoning"],
    operations: TEXT_OPERATIONS,
  },
  groq: {
    id: "groq",
    envKey: "GROQ_API_KEY",
    baseUrl: "https://api.groq.com/openai/v1",
    healthCheck: {
      path: "/models",
      authHeader: "Authorization",
      authPrefix: "Bearer ",
    },
    liteLlm: { aliases: ["groq"], modelPrefixes: ["groq"] },
    minimumAudioSeconds: "10",
    costMode: "price_table",
    kinds: ["llm", "stt"],
    variants: ["standard", "reasoning", "batch"],
    operations: TEXT_OPERATIONS,
  },
  deepgram: {
    id: "deepgram",
    envKey: "DEEPGRAM_API_KEY",
    baseUrl: "https://api.deepgram.com",
    healthCheck: {
      path: "/projects",
      basePath: "/v1",
      authHeader: "Authorization",
      authPrefix: "Token ",
    },
    liteLlm: { aliases: ["deepgram"], modelPrefixes: ["deepgram"] },
    costMode: "price_table",
    kinds: ["stt", "tts"],
    variants: ["standard"],
    operations: {
      "speech.transcribe": DEEPGRAM_TRANSCRIPTION,
      "speech.realtime": DEEPGRAM_TRANSCRIPTION,
    },
  },
  deepl: {
    id: "deepl",
    envKey: "DEEPL_API_KEY",
    baseUrl: "https://api.deepl.com",
    healthCheck: {
      path: "/v2/usage",
      authHeader: "Authorization",
      authPrefix: "DeepL-Auth-Key ",
    },
    alternateBaseUrl: { keySuffix: ":fx", url: "https://api-free.deepl.com" },
    costMode: "price_table",
    kinds: ["mt"],
    variants: ["standard"],
    operations: { "text.translate": { variants: ["standard"] } },
  },
  google_translate: {
    id: "google_translate",
    envKey: "GOOGLE_TRANSLATE_API_KEY",
    baseUrl: "https://translation.googleapis.com",
    healthCheck: {
      path: "/language/translate/v2/languages?target=en",
      authHeader: "x-goog-api-key",
    },
    costMode: "price_table",
    kinds: ["mt"],
    variants: ["standard"],
    operations: { "text.translate": { variants: ["standard"] } },
  },
  jina: {
    id: "jina",
    endpoints: { search: "/", fetch: "https://r.jina.ai" },
    envKey: "JINA_API_KEY",
    baseUrl: "https://s.jina.ai",
    costMode: "price_table",
    kinds: ["search"],
    variants: ["standard"],
    operations: {
      "web.search": { variants: ["standard"], estimate: { tokens: "20000" } },
      "web.fetch": { variants: ["standard"], estimate: { tokens: "50000" } },
    },
  },
  tavily: {
    id: "tavily",
    envKey: "TAVILY_API_KEY",
    baseUrl: "https://api.tavily.com",
    costMode: "price_table",
    kinds: ["search"],
    variants: ["standard"],
    operations: { "web.search": PER_REQUEST, "web.fetch": PER_REQUEST },
  },
  brave: {
    id: "brave",
    endpoints: { search: "/res/v1/web/search" },
    envKey: "BRAVE_API_KEY",
    baseUrl: "https://api.search.brave.com",
    costMode: "price_table",
    kinds: ["search"],
    variants: ["standard"],
    operations: { "web.search": PER_REQUEST },
  },
  serper: {
    id: "serper",
    endpoints: { search: "/search" },
    envKey: "SERPER_API_KEY",
    baseUrl: "https://google.serper.dev",
    costMode: "price_table",
    kinds: ["search"],
    variants: ["standard"],
    operations: { "web.search": PER_REQUEST },
  },
  elevenlabs: {
    id: "elevenlabs",
    costMode: "price_table",
    kinds: ["tts"],
    variants: ["standard"],
    operations: {},
  },
  mistral: {
    id: "mistral",
    liteLlm: { aliases: ["mistral"], modelPrefixes: ["mistral"] },
    costMode: "price_table",
    kinds: ["llm"],
    variants: ["standard"],
    operations: {},
  },
  cohere: {
    id: "cohere",
    liteLlm: { aliases: ["cohere", "cohere_chat"], modelPrefixes: ["cohere"] },
    costMode: "price_table",
    kinds: ["embed"],
    variants: ["standard"],
    operations: {},
  },
};

export const AI_PROVIDERS = Object.keys(AI_PROVIDER_REGISTRY);

export function getAiProviderSpec(
  provider: string,
): AiProviderSpec | undefined {
  return Object.hasOwn(AI_PROVIDER_REGISTRY, provider)
    ? AI_PROVIDER_REGISTRY[provider]
    : undefined;
}

export function getAiProviderBaseUrl(provider: string, apiKey?: string) {
  const spec = getAiProviderSpec(provider);
  const alternate = spec?.alternateBaseUrl;
  return alternate && apiKey?.trim().endsWith(alternate.keySuffix)
    ? alternate.url
    : spec?.baseUrl;
}

export function supportsProviderCredentialTest(provider: string): boolean {
  return Boolean(getAiProviderSpec(provider)?.healthCheck);
}

export function getAiProviderCostMode(provider: string): AiProviderCostMode {
  return getAiProviderSpec(provider)?.costMode ?? "price_table";
}

export function isGatewayModelExecutable(model: OperationModel): boolean {
  const spec = getAiProviderSpec(model.provider);
  if (!spec) return false;
  return (Object.keys(spec.operations) as AiOperation[]).some((operation) =>
    supportsAiOperation(model, operation),
  );
}

export function supportsAiOperation(
  model: OperationModel,
  operation: AiOperation,
): boolean {
  const variants: readonly string[] | undefined = getAiProviderSpec(
    model.provider,
  )?.operations[operation]?.variants;
  if (!variants?.includes(model.variant)) return false;
  const capabilities = operationCapabilitiesSchema.safeParse(
    model.capabilities ?? {},
  );
  if (!capabilities.success) return false;
  return (
    capabilities.data.gatewayOperations?.includes(operation) ??
    AI_OPERATIONS[operation].kind === model.kind
  );
}

export const legacyModelCapabilitiesSchema = z.object({
  contextWindowTokens: z.number().int().positive().nullable().optional(),
  maxOutputTokens: z.number().int().positive().nullable().optional(),
  canUseImages: z.boolean().optional(),
  canUseAudio: z.boolean().optional(),
  canUseVideo: z.boolean().optional(),
  canUsePdf: z.boolean().optional(),
  canUseTools: z.boolean().optional(),
  supportsReasoning: z.boolean().optional(),
  supportsStructuredOutput: z.boolean().optional(),
  supportsWebSearch: z.boolean().optional(),
  supportsDiarization: z.boolean().optional(),
});

const capabilityList = z.array(z.string().trim().min(1).max(120)).max(100);
const timedMediaCapabilities = {
  maxDurationSeconds: z.number().positive().optional(),
  formats: capabilityList.optional(),
};
const kindCapabilities = {
  llm: {},
  stt: timedMediaCapabilities,
  tts: { ...timedMediaCapabilities, voices: capabilityList.optional() },
  image: {
    resolutions: capabilityList.optional(),
    qualities: capabilityList.optional(),
    formats: capabilityList.optional(),
  },
  video: {
    ...timedMediaCapabilities,
    resolutions: capabilityList.optional(),
    frameRates: z.array(z.number().positive()).max(100).optional(),
    supportsAudio: z.boolean().optional(),
  },
  mt: { languages: capabilityList.optional() },
  embed: {
    dimensions: z.array(z.number().int().positive()).max(100).optional(),
  },
  search: {
    operations: z
      .array(z.enum(["search", "fetch"]))
      .min(1)
      .max(2)
      .optional(),
  },
} satisfies Record<AiModelKind, z.ZodRawShape>;

export function modelCapabilitiesSchema(kind: AiModelKind) {
  return legacyModelCapabilitiesSchema
    .extend(operationCapabilitiesSchema.shape)
    .extend(kindCapabilities[kind])
    .strict();
}

export function legacyModelCapabilities(value: unknown) {
  const parsed = legacyModelCapabilitiesSchema.parse(value);
  return {
    contextWindowTokens: parsed.contextWindowTokens ?? null,
    maxOutputTokens: parsed.maxOutputTokens ?? null,
    canUseImages: parsed.canUseImages ?? false,
    canUseAudio: parsed.canUseAudio ?? false,
    canUseVideo: parsed.canUseVideo ?? false,
    canUsePdf: parsed.canUsePdf ?? false,
    canUseTools: parsed.canUseTools ?? false,
    supportsReasoning: parsed.supportsReasoning ?? false,
    supportsStructuredOutput: parsed.supportsStructuredOutput ?? false,
    supportsWebSearch: parsed.supportsWebSearch ?? false,
    supportsDiarization: parsed.supportsDiarization ?? false,
  };
}

export function configuredWebOperations(value: unknown) {
  return z.object(kindCapabilities.search).parse(value ?? {}).operations;
}

export const gatewayCatalogSchema = z.object({
  models: z.array(
    z
      .object({
        id: z.uuid(),
        provider: z.string(),
        model: z.string(),
        variant: z.string(),
        kind: aiModelKindSchema,
        status: aiModelStatusSchema,
        hasActivePrice: z.boolean(),
        displayName: z.string().nullable().optional(),
        contextWindowTokens: z.number().int().positive().nullable().optional(),
        maxOutputTokens: z.number().int().positive().nullable().optional(),
        canUseImages: z.boolean().default(false),
        canUseAudio: z.boolean().default(false),
        canUseVideo: z.boolean().default(false),
        canUsePdf: z.boolean().default(false),
        canUseTools: z.boolean().default(false),
        supportsReasoning: z.boolean().default(false),
        supportsStructuredOutput: z.boolean().default(false),
        supportsWebSearch: z.boolean().default(false),
        supportsDiarization: z.boolean().default(false),
        capabilities: z.record(z.string(), z.unknown()).optional(),
      })
      .refine(
        ({ kind, capabilities }) =>
          capabilities === undefined ||
          modelCapabilitiesSchema(kind).safeParse(capabilities).success,
        { path: ["capabilities"] },
      ),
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
    continuousCreditGrants: z.boolean().optional(),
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

export const meCatalogSchema = z.object({
  productId: z.uuid(),
  productCode: z.string(),
  plans: z.array(catalogPlanSchema),
  creditPacks: z.array(catalogCreditPackSchema),
  activePlanCodes: z.array(z.string()),
  defaultPlanCode: z.string().nullable().optional(),
  productNames: z.record(z.string(), z.string()).optional(),
});
export type MeCatalog = z.infer<typeof meCatalogSchema>;

export const meBillingSubscriptionSchema = z.object({
  id: z.uuid(),
  source: z.string(),
  status: z.string(),
  planCode: z.string(),
  planName: z.string(),
  planKind: z.enum(["base", "addon", "bundle"]),
  productScope: z.array(z.string()),
  currentPeriodStart: z.iso.datetime(),
  currentPeriodEnd: z.iso.datetime(),
  trialEndsAt: z.iso.datetime().nullable(),
  cancelAtPeriodEnd: z.boolean(),
  endedAt: z.iso.datetime().nullable(),
});
export type MeBillingSubscription = z.infer<typeof meBillingSubscriptionSchema>;

export const meBillingPaymentSchema = z.object({
  id: z.uuid(),
  kind: z.string(),
  status: z.string(),
  source: z.string(),
  amountMicros: unsignedInteger,
  currency: z.string(),
  paidAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  planName: z.string().nullable(),
});
export type MeBillingPayment = z.infer<typeof meBillingPaymentSchema>;

export const meBillingSchema = z.object({
  subscriptions: z.array(meBillingSubscriptionSchema),
  payments: z.array(meBillingPaymentSchema),
  productNames: z.record(z.string(), z.string()),
});
export type MeBilling = z.infer<typeof meBillingSchema>;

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
  "credentials:read",
  "byok:write",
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

export const ALL_PRODUCT_WEBHOOK_EVENTS = [
  ...PRODUCT_WEBHOOK_EVENTS,
  "webhook.test",
] as const;
export const allProductWebhookEventSchema = z.enum(ALL_PRODUCT_WEBHOOK_EVENTS);
export type AllProductWebhookEvent = z.infer<
  typeof allProductWebhookEventSchema
>;

export const webhookEnvelopeSchema = z.object({
  id: z.string().min(1),
  type: allProductWebhookEventSchema,
  productId: z.string().nullable(),
  occurredAt: z.string(),
  data: z.record(z.string(), z.unknown()),
});
export type WebhookEnvelope = z.infer<typeof webhookEnvelopeSchema>;

export const WEBHOOK_SIGNATURE_HEADERS = {
  id: "webhook-id",
  timestamp: "webhook-timestamp",
  signature: "webhook-signature",
} as const;

export const BYOK_MODES = ["auto", "byok", "platform"] as const;
export const byokModeSchema = z.enum(BYOK_MODES);
export type ByokMode = z.infer<typeof byokModeSchema>;

export function makeKeyHint(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (trimmed.length < 10) return "****";
  return `${trimmed.slice(0, 3)}...${trimmed.slice(-4)}`;
}

export const PROVIDER_CREDENTIAL_STATUSES = ["active", "disabled"] as const;
export const providerCredentialStatusSchema = z.enum(
  PROVIDER_CREDENTIAL_STATUSES,
);
export type ProviderCredentialStatus = z.infer<
  typeof providerCredentialStatusSchema
>;

export const providerCredentialConfigSchema = z
  .object({
    baseUrl: z.url().optional(),
    organizationId: z.string().trim().min(1).max(200).optional(),
    region: z.string().trim().min(1).max(64).optional(),
  })
  .strict();
export type ProviderCredentialConfig = z.infer<
  typeof providerCredentialConfigSchema
>;

export const productProviderCredentialSummarySchema = z.object({
  id: z.uuid(),
  productId: z.uuid(),
  provider: z.string(),
  keyHint: z.string(),
  keyVersion: z.number().int().positive(),
  config: providerCredentialConfigSchema.nullable(),
  status: providerCredentialStatusSchema,
  lastUsedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type ProductProviderCredentialSummary = z.infer<
  typeof productProviderCredentialSummarySchema
>;

export const accountProviderCredentialSummarySchema = z.object({
  id: z.uuid(),
  accountId: z.uuid(),
  productId: z.uuid(),
  provider: z.string(),
  keyHint: z.string(),
  keyVersion: z.number().int().positive(),
  config: providerCredentialConfigSchema.nullable(),
  status: providerCredentialStatusSchema,
  lastUsedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type AccountProviderCredentialSummary = z.infer<
  typeof accountProviderCredentialSummarySchema
>;
export const accountProviderCredentialSummariesSchema = z.array(
  accountProviderCredentialSummarySchema,
);

export const resolvedProviderCredentialSchema = z.object({
  provider: z.string(),
  apiKey: z.string().min(1),
  config: providerCredentialConfigSchema.nullable(),
  source: z.enum(["product", "account"]),
});
export type ResolvedProviderCredential = z.infer<
  typeof resolvedProviderCredentialSchema
>;

export const resolvedProductCredentialsSchema = z.object({
  productId: z.uuid(),
  credentials: z.array(resolvedProviderCredentialSchema),
});
export type ResolvedProductCredentials = z.infer<
  typeof resolvedProductCredentialsSchema
>;

export const resolvedAccountCredentialSchema = z.object({
  credential: resolvedProviderCredentialSchema.nullable(),
});
export type ResolvedAccountCredential = z.infer<
  typeof resolvedAccountCredentialSchema
>;

export const byokUsageResponseSchema = z.object({
  id: z.uuid(),
  byok: z.literal(true),
  costNanos: z.literal("0"),
  creditsChargedMilli: z.literal("0"),
});
export type ByokUsageResponse = z.infer<typeof byokUsageResponseSchema>;

export const byokAuthorizeResponseSchema = z.object({
  allowed: z.literal(true),
  model: z.object({
    id: z.uuid(),
    provider: z.string(),
    model: z.string(),
    variant: z.string(),
    kind: z.string(),
  }),
});
export type ByokAuthorizeResponse = z.infer<typeof byokAuthorizeResponseSchema>;

export const providerCredentialTestResultSchema = z.object({
  valid: z.boolean(),
  skipped: z.boolean().optional(),
  status: z.number().int().optional(),
  errorCode: z.string().optional(),
});
export type ProviderCredentialTestResult = z.infer<
  typeof providerCredentialTestResultSchema
>;

export const wsTicketChannelSchema = z.enum(["stt", "live"]);
export type WsTicketChannel = z.infer<typeof wsTicketChannelSchema>;

export const wsTicketResponseSchema = z.object({
  ticket: z.string().min(1),
  expiresInSec: z.number().int().positive(),
});
export type WsTicketResponse = z.infer<typeof wsTicketResponseSchema>;

export const PRICING_SYNC_SOURCES = ["litellm", "openrouter"] as const;
export const pricingSyncSourceSchema = z.enum(PRICING_SYNC_SOURCES);
export type PricingSyncSource = z.infer<typeof pricingSyncSourceSchema>;

export const PRICING_SYNC_DIFF_STATUSES = [
  "new",
  "price_changed",
  "up_to_date",
  "deprecated",
] as const;
export const pricingSyncDiffStatusSchema = z.enum(PRICING_SYNC_DIFF_STATUSES);
export type PricingSyncDiffStatus = z.infer<typeof pricingSyncDiffStatusSchema>;

export const PRICING_SYNC_DEPRECATION_REASONS = [
  "deprecation_date",
  "missing_from_source",
] as const;
export const pricingSyncDeprecationReasonSchema = z.enum(
  PRICING_SYNC_DEPRECATION_REASONS,
);
export type PricingSyncDeprecationReason = z.infer<
  typeof pricingSyncDeprecationReasonSchema
>;

export const meterNameSchema = z.string().min(1).max(80);

// Unregistered names remain valid for custom price tables.
export const AI_METER_REGISTRY = {
  input_tokens: {
    unit: "token",
    kinds: ["llm", "embed", "stt"],
    contextInput: true,
  },
  output_tokens: { unit: "token", kinds: ["llm", "stt"] },
  cached_input_tokens: {
    unit: "token",
    kinds: ["llm", "stt"],
    fallback: "input_tokens",
    contextInput: true,
  },
  cache_write_tokens: {
    unit: "token",
    kinds: ["llm", "stt"],
    fallback: "input_tokens",
    contextInput: true,
  },
  audio_input_tokens: {
    unit: "token",
    kinds: ["llm", "stt"],
    fallback: "input_tokens",
    contextInput: true,
  },
  reasoning_tokens: {
    unit: "token",
    kinds: ["llm"],
    fallback: "output_tokens",
  },
  tokens: { unit: "token", kinds: ["search"] },
  audio_seconds: { unit: "second", kinds: ["stt", "tts"] },
  audio_milliseconds: { unit: "millisecond", kinds: ["stt", "tts"] },
  audio_output_tokens: {
    unit: "token",
    kinds: ["llm", "tts"],
    fallback: "output_tokens",
  },
  video_seconds: { unit: "second", kinds: ["video"] },
  characters: { unit: "character", kinds: ["mt", "tts"] },
  images: { unit: "image", kinds: ["image"] },
  requests: { unit: "request", kinds: AI_MODEL_KINDS },
  searches: { unit: "search", kinds: ["search"] },
  pages: { unit: "page", kinds: ["search"] },
  tool_calls: { unit: "call", kinds: ["llm"] },
  compute_seconds: { unit: "second", kinds: AI_MODEL_KINDS },
  credits: { unit: "credit", kinds: ["search"] },
} satisfies Record<
  string,
  {
    unit: string;
    kinds: readonly AiModelKind[];
    fallback?: string;
    contextInput?: boolean;
  }
>;

export function getMeterFallback(meter: string): string | undefined {
  const registry: Readonly<
    Partial<Record<string, { unit: string; fallback?: string }>>
  > = AI_METER_REGISTRY;
  return Object.hasOwn(registry, meter) ? registry[meter]?.fallback : undefined;
}

export const pricingDimensionsSchema = z.record(
  z.string().regex(/^[a-z][a-z0-9_]{0,79}$/),
  z.union([z.string().min(1).max(120), z.boolean(), z.number().finite()]),
);
export type PricingDimensions = z.infer<typeof pricingDimensionsSchema>;

export const usageItemSchema = z
  .object({
    meter: meterNameSchema,
    quantity: z
      .string()
      .regex(/^(0|[1-9][0-9]{0,18})$/)
      .pipe(z.string().refine((v) => BigInt(v) <= 9223372036854775807n)),
    dimensions: pricingDimensionsSchema.optional(),
  })
  .strict();
export const usageItemsSchema = z.array(usageItemSchema).min(1).max(100);
export type UsageItem = z.infer<typeof usageItemSchema>;

export const modelPriceTierSchema = z.union([
  z
    .object({
      type: z.literal("context_tokens"),
      from: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({
      type: z.literal("attributes"),
      attributes: pricingDimensionsSchema.refine(
        (value) => Object.keys(value).length > 0,
      ),
    })
    .strict(),
  z.object({ fromContextTokens: z.number().int().nonnegative() }),
]);

export const pricingSyncPriceItemSchema = z.object({
  meter: z.string().min(1),
  unitNanos: unsignedInteger,
  per: unsignedInteger,
  tier: modelPriceTierSchema.nullable().optional(),
  minBillableUnits: unsignedInteger.nullable().optional(),
  billingIncrement: unsignedInteger
    .refine((v) => BigInt(v) > 0n)
    .nullable()
    .optional(),
});
export type PricingSyncPriceItem = z.infer<typeof pricingSyncPriceItemSchema>;

export const pricingSyncPreviewRequestSchema = z
  .object({
    source: pricingSyncSourceSchema,
  })
  .strict();
export type PricingSyncPreviewRequest = z.infer<
  typeof pricingSyncPreviewRequestSchema
>;

export const pricingSyncDiffEntrySchema = z.object({
  key: z.string().min(1),
  status: pricingSyncDiffStatusSchema,
  provider: z.string().min(1),
  model: z.string().min(1),
  variant: z.string().min(1),
  kind: aiModelKindSchema,
  existingModelId: z.uuid().nullable(),
  existingStatus: aiModelStatusSchema.nullable(),
  displayName: z.string().nullable(),
  contextWindowTokens: z.number().int().positive().nullable(),
  maxOutputTokens: z.number().int().positive().nullable(),
  canUseImages: z.boolean(),
  canUseAudio: z.boolean(),
  canUseVideo: z.boolean(),
  canUsePdf: z.boolean(),
  canUseTools: z.boolean(),
  supportsReasoning: z.boolean(),
  supportsStructuredOutput: z.boolean(),
  supportsWebSearch: z.boolean(),
  supportsDiarization: z.boolean(),
  deprecationDate: z.string().nullable(),
  deprecationReason: pricingSyncDeprecationReasonSchema.nullable(),
  currentItems: z.array(pricingSyncPriceItemSchema),
  proposedItems: z.array(pricingSyncPriceItemSchema),
  unmappedPriceFields: z.array(z.string()).optional(),
});
export type PricingSyncDiffEntry = z.infer<typeof pricingSyncDiffEntrySchema>;

export const pricingSyncPreviewResponseSchema = z.object({
  source: pricingSyncSourceSchema,
  fetchedAt: z.iso.datetime(),
  coveredProviders: z.array(z.string()),
  uncoveredProviders: z.array(z.string()),
  counts: z.object({
    new: z.number().int().nonnegative(),
    priceChanged: z.number().int().nonnegative(),
    upToDate: z.number().int().nonnegative(),
    deprecated: z.number().int().nonnegative(),
  }),
  entries: z.array(pricingSyncDiffEntrySchema),
});
export type PricingSyncPreviewResponse = z.infer<
  typeof pricingSyncPreviewResponseSchema
>;

export const pricingSyncCreateModelItemSchema = z
  .object({
    provider: z.string().min(1).max(60),
    model: z.string().min(1).max(200),
    variant: z.string().min(1).max(60).default("standard"),
    kind: aiModelKindSchema,
    displayName: z.string().max(200).nullable().optional(),
    contextWindowTokens: z.number().int().positive().nullable().optional(),
    maxOutputTokens: z.number().int().positive().nullable().optional(),
    canUseImages: z.boolean().optional(),
    canUseAudio: z.boolean().optional(),
    canUseVideo: z.boolean().optional(),
    canUsePdf: z.boolean().optional(),
    canUseTools: z.boolean().optional(),
    supportsReasoning: z.boolean().optional(),
    supportsStructuredOutput: z.boolean().optional(),
    supportsWebSearch: z.boolean().optional(),
    supportsDiarization: z.boolean().optional(),
    items: z.array(pricingSyncPriceItemSchema).min(1),
  })
  .strict();

export const pricingSyncUpdatePriceItemSchema = z
  .object({
    modelId: z.uuid(),
    items: z.array(pricingSyncPriceItemSchema).min(1),
  })
  .strict();

export const pricingSyncApplyRequestSchema = z
  .object({
    source: pricingSyncSourceSchema,
    createModels: z.array(pricingSyncCreateModelItemSchema).default([]),
    updatePrices: z.array(pricingSyncUpdatePriceItemSchema).default([]),
    deprecateModelIds: z.array(z.uuid()).default([]),
  })
  .strict();
export type PricingSyncApplyRequest = z.infer<
  typeof pricingSyncApplyRequestSchema
>;

export const pricingSyncApplyResponseSchema = z.object({
  createdModels: z.number().int().nonnegative(),
  updatedPrices: z.number().int().nonnegative(),
  deprecatedModels: z.number().int().nonnegative(),
});
export type PricingSyncApplyResponse = z.infer<
  typeof pricingSyncApplyResponseSchema
>;

export const translateRequestSchema = z
  .object({
    model: z.string().trim().min(1).max(200),
    texts: z.array(z.string().max(100_000)).min(1).max(128),
    targetLanguage: z.string().trim().min(2).max(32),
    sourceLanguage: z.string().trim().min(2).max(32).optional(),
    format: z.enum(["text", "html"]).default("text"),
  })
  .strict();
export type TranslateRequest = z.infer<typeof translateRequestSchema>;

export const translateResponseSchema = z.object({
  translations: z.array(z.string()),
  detectedSourceLanguage: z.string().optional(),
  provider: z.string(),
  model: z.string(),
  usage: z.object({
    characters: z.number().int().nonnegative(),
  }),
});
export type TranslateResponse = z.infer<typeof translateResponseSchema>;

export const webSearchUsageSchema = z.object({
  tokens: z.number().int().nonnegative().optional(),
  requests: z.number().int().nonnegative().optional(),
});
export type WebSearchUsage = z.infer<typeof webSearchUsageSchema>;

export const webSearchRequestSchema = z
  .object({
    model: z.string().trim().min(1).max(200).optional(),
    query: z.string().trim().min(1).max(1000),
    count: z.number().int().min(1).max(20).optional(),
    country: z
      .string()
      .trim()
      .regex(/^[a-zA-Z]{2}$/)
      .optional(),
    language: z
      .string()
      .trim()
      .min(1)
      .max(16)
      .regex(/^[a-zA-Z0-9_-]+$/)
      .optional(),
    location: z.string().trim().min(1).max(200).optional(),
    page: z.number().int().min(1).max(100).optional(),
    site: z.string().trim().min(1).max(255).optional(),
  })
  .strict();
export type WebSearchRequest = z.infer<typeof webSearchRequestSchema>;

export const webSearchResultItemSchema = z.object({
  title: z.string(),
  url: z.string(),
  description: z.string(),
  content: z.string().optional(),
});
export type WebSearchResultItem = z.infer<typeof webSearchResultItemSchema>;

export const webSearchResponseSchema = z.object({
  results: z.array(webSearchResultItemSchema),
  provider: z.string(),
  model: z.string(),
  usage: webSearchUsageSchema,
});
export type WebSearchResponse = z.infer<typeof webSearchResponseSchema>;

export const webFetchRequestSchema = z
  .object({
    model: z.string().trim().min(1).max(200).optional(),
    url: z.url().refine((raw) => {
      try {
        const parsed = new URL(raw);
        return (
          (parsed.protocol === "http:" || parsed.protocol === "https:") &&
          !parsed.username &&
          !parsed.password
        );
      } catch {
        return false;
      }
    }, "URL must use http or https without credentials"),
    locale: z.string().trim().min(1).max(35).optional(),
  })
  .strict();
export type WebFetchRequest = z.infer<typeof webFetchRequestSchema>;

export const webFetchResponseSchema = z.object({
  url: z.string(),
  title: z.string().optional(),
  content: z.string(),
  provider: z.string(),
  model: z.string(),
  usage: webSearchUsageSchema,
});
export type WebFetchResponse = z.infer<typeof webFetchResponseSchema>;

export {
  API_KEYS_INVALIDATION_CHANNEL,
  API_KEY_PREFIXES,
  classifyGatewayToken,
  computeCrc32Hex,
  formatPrefixedApiKey,
  verifyPrefixedApiKeyFormat,
  type ApiKeyKind,
  type GatewayTokenKind,
} from "./api-keys.js";

export { parseOidcProductClients } from "./oidc.js";
