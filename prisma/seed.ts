import "dotenv/config";
import { createHash } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../apps/api/src/generated/prisma/client.js";
import {
  formatPrefixedApiKey,
  modelCapabilitiesSchema,
} from "../packages/contracts/src/index.js";

// Fixed IDs for the real TyCo product (see .env.example).
const TYCO_PRODUCT_ID = "0193a000-0000-7000-8000-000000000001";
const TYCO_CREDIT_RATE_ID = "0193a000-0000-7000-8000-000000000003";
const TYCO_LLM_FEATURE_ID = "0193a000-0000-7000-8000-000000000005";
const TYCO_MARKUP_ID = "0193a000-0000-7000-8000-000000000006";
const TYCO_STT_FEATURE_ID = "0193a000-0000-7000-8000-000000000007";
const TYCO_MT_FEATURE_ID = "0193a000-0000-7000-8000-000000000008";
const TYCO_WEB_SEARCH_FEATURE_ID = "0193a000-0000-7000-8000-000000000009";
const TYCO_WEB_FETCH_FEATURE_ID = "0193a000-0000-7000-8000-00000000000a";
const TYCO_PLAN_FREE_ID = "0193a000-0000-7000-8000-000000000031";
const TYCO_PLAN_PRO_ID = "0193a000-0000-7000-8000-000000000032";
const TYCO_OFFER_PRO_MONTHLY_ID = "0193a000-0000-7000-8000-000000000033";
const TYCO_OFFER_PRO_YEARLY_ID = "0193a000-0000-7000-8000-000000000034";
const TYCO_PACK_900_OFFER_ID = "0193a000-0000-7000-8000-000000000035";
const TYCO_PACK_2500_OFFER_ID = "0193a000-0000-7000-8000-000000000036";

// Fixed IDs for local dev admin & demo sandbox product (non-production only).
const DEV_ACCOUNT_ID = "0193a000-0000-7000-8000-000000000002";
const DEV_IDENTITY_ID = "0193a000-0000-7000-8000-000000000004";

const DEMO_PRODUCT_ID = "0193a000-0000-7000-8000-000000000101";
const DEMO_CREDIT_RATE_ID = "0193a000-0000-7000-8000-000000000103";
const DEMO_LLM_CHAT_FEATURE_ID = "0193a000-0000-7000-8000-000000000105";
const DEMO_MARKUP_ID = "0193a000-0000-7000-8000-000000000106";
const DEMO_LLM_SUMMARIZE_FEATURE_ID = "0193a000-0000-7000-8000-000000000107";
const DEMO_IMAGE_FEATURE_ID = "0193a000-0000-7000-8000-000000000108";

const STAFF_ADMIN_ID = "0193a000-0000-7000-8000-000000000011";
const STAFF_SUPPORT_ID = "0193a000-0000-7000-8000-000000000012";
const STAFF_VIEWER_ID = "0193a000-0000-7000-8000-000000000013";

const CUSTOMER_1_IDENTITY_ID = "0193a000-0000-7000-8000-000000000021";
const CUSTOMER_1_ACCOUNT_ID = "0193a000-0000-7000-8000-000000000022";
const CUSTOMER_2_IDENTITY_ID = "0193a000-0000-7000-8000-000000000023";
const CUSTOMER_2_ACCOUNT_ID = "0193a000-0000-7000-8000-000000000024";
const CUSTOMER_3_ACCOUNT_ID = "0193a000-0000-7000-8000-000000000025";

const DEMO_PLAN_STARTER_ID = "0193a000-0000-7000-8000-000000000121";
const DEMO_PLAN_PRO_ID = "0193a000-0000-7000-8000-000000000122";
const DEMO_PLAN_TEAM_ID = "0193a000-0000-7000-8000-000000000123";

const DEMO_OFFER_IDS = {
  starterMonthly: "0193a000-0000-7000-8000-000000000131",
  starterYearly: "0193a000-0000-7000-8000-000000000132",
  proMonthly: "0193a000-0000-7000-8000-000000000133",
  proYearly: "0193a000-0000-7000-8000-000000000134",
  teamMonthly: "0193a000-0000-7000-8000-000000000135",
} as const;

const DEMO_PACK_OFFER_IDS = {
  pack500: "0193a000-0000-7000-8000-000000000141",
  pack2000: "0193a000-0000-7000-8000-000000000142",
  pack10000: "0193a000-0000-7000-8000-000000000143",
} as const;

const AUDIT_IDS = [
  "0193a000-0000-7000-8000-000000000161",
  "0193a000-0000-7000-8000-000000000162",
  "0193a000-0000-7000-8000-000000000163",
  "0193a000-0000-7000-8000-000000000164",
  "0193a000-0000-7000-8000-000000000165",
  "0193a000-0000-7000-8000-000000000166",
] as const;

const USAGE_IDS = [
  "0193a000-0000-7000-8000-000000000171",
  "0193a000-0000-7000-8000-000000000172",
  "0193a000-0000-7000-8000-000000000173",
  "0193a000-0000-7000-8000-000000000174",
] as const;

const INITIAL_GRANT_MILLI = 1_000_000n; // 1000 credits
const TYCO_DEV_BILLING_API_KEY = formatPrefixedApiKey(
  "product",
  "tyco_dev_billing_key_local",
);
const DEMO_DEV_BILLING_API_KEY = formatPrefixedApiKey(
  "product",
  "demo_dev_billing_key_local",
);
const EFFECTIVE_FROM = new Date("2026-01-01T00:00:00Z");
const PER_MILLION = 1_000_000n;

interface SeedRoute {
  provider: string;
  model: string;
  kind?: "llm" | "stt" | "mt" | "search";
  displayName: string;
  contextWindowTokens: number;
  maxOutputTokens: number;
  canUseImages: boolean;
  canUseTools: boolean;
  supportsReasoning: boolean;
  items: Array<{ meter: string; unitNanos: bigint; per?: bigint }>;
}

const LLM_ROUTES: SeedRoute[] = [
  {
    provider: "google",
    model: "gemini-2.5-flash",
    displayName: "Gemini 2.5 Flash",
    contextWindowTokens: 1_048_576,
    maxOutputTokens: 65_536,
    canUseImages: true,
    canUseTools: true,
    supportsReasoning: true,
    items: [
      { meter: "input_tokens", unitNanos: 300_000_000n },
      { meter: "cached_input_tokens", unitNanos: 75_000_000n },
      { meter: "output_tokens", unitNanos: 2_500_000_000n },
    ],
  },
  {
    provider: "openrouter",
    model: "openai/gpt-4o-mini",
    displayName: "GPT-4o mini (OpenRouter)",
    contextWindowTokens: 128_000,
    maxOutputTokens: 16_384,
    canUseImages: true,
    canUseTools: true,
    supportsReasoning: false,
    items: [
      { meter: "input_tokens", unitNanos: 150_000_000n },
      { meter: "cached_input_tokens", unitNanos: 75_000_000n },
      { meter: "output_tokens", unitNanos: 600_000_000n },
    ],
  },
  {
    provider: "openrouter",
    model: "openai/gpt-4.1-mini",
    displayName: "GPT-4.1 mini (OpenRouter)",
    contextWindowTokens: 1_047_576,
    maxOutputTokens: 32_768,
    canUseImages: true,
    canUseTools: true,
    supportsReasoning: false,
    items: [
      { meter: "input_tokens", unitNanos: 400_000_000n },
      { meter: "cached_input_tokens", unitNanos: 100_000_000n },
      { meter: "output_tokens", unitNanos: 1_600_000_000n },
    ],
  },
  {
    provider: "deepseek",
    model: "deepseek-chat",
    displayName: "DeepSeek Chat",
    contextWindowTokens: 128_000,
    maxOutputTokens: 8_192,
    canUseImages: false,
    canUseTools: true,
    supportsReasoning: false,
    items: [
      { meter: "input_tokens", unitNanos: 270_000_000n },
      { meter: "cached_input_tokens", unitNanos: 70_000_000n },
      { meter: "output_tokens", unitNanos: 1_100_000_000n },
    ],
  },
  {
    provider: "deepseek",
    model: "deepseek-reasoner",
    displayName: "DeepSeek Reasoner",
    contextWindowTokens: 128_000,
    maxOutputTokens: 64_000,
    canUseImages: false,
    canUseTools: true,
    supportsReasoning: true,
    items: [
      { meter: "input_tokens", unitNanos: 550_000_000n },
      { meter: "cached_input_tokens", unitNanos: 140_000_000n },
      { meter: "output_tokens", unitNanos: 2_190_000_000n },
    ],
  },
  {
    provider: "openai",
    model: "gpt-4o-mini",
    displayName: "GPT-4o mini",
    contextWindowTokens: 128_000,
    maxOutputTokens: 16_384,
    canUseImages: true,
    canUseTools: true,
    supportsReasoning: false,
    items: [
      { meter: "input_tokens", unitNanos: 150_000_000n },
      { meter: "cached_input_tokens", unitNanos: 75_000_000n },
      { meter: "output_tokens", unitNanos: 600_000_000n },
    ],
  },
  {
    provider: "anthropic",
    model: "claude-sonnet-4-20250514",
    displayName: "Claude Sonnet 4",
    contextWindowTokens: 200_000,
    maxOutputTokens: 64_000,
    canUseImages: true,
    canUseTools: true,
    supportsReasoning: true,
    items: [
      { meter: "input_tokens", unitNanos: 3_000_000_000n },
      { meter: "cached_input_tokens", unitNanos: 300_000_000n },
      { meter: "cache_write_tokens", unitNanos: 3_750_000_000n },
      { meter: "output_tokens", unitNanos: 15_000_000_000n },
    ],
  },
];

const STT_ROUTES: SeedRoute[] = [
  {
    provider: "deepgram",
    model: "nova-3",
    kind: "stt",
    displayName: "Deepgram Nova-3",
    contextWindowTokens: 0,
    maxOutputTokens: 0,
    canUseImages: false,
    canUseTools: false,
    supportsReasoning: false,
    items: [{ meter: "audio_seconds", unitNanos: 128_334n, per: 1n }],
  },
  {
    provider: "google",
    model: "gemini-3.5-transcribe-live",
    kind: "stt",
    displayName: "Gemini 3.5 Transcribe Live",
    contextWindowTokens: 1_048_576,
    maxOutputTokens: 65_536,
    canUseImages: false,
    canUseTools: false,
    supportsReasoning: false,
    items: [
      { meter: "audio_input_tokens", unitNanos: 3_000_000_000n },
      { meter: "input_tokens", unitNanos: 300_000_000n },
      { meter: "output_tokens", unitNanos: 2_500_000_000n },
    ],
  },
];

const MT_ROUTES: SeedRoute[] = [
  {
    provider: "deepl",
    model: "quality_optimized",
    kind: "mt",
    displayName: "DeepL (Quality Optimized)",
    contextWindowTokens: 0,
    maxOutputTokens: 0,
    canUseImages: false,
    canUseTools: false,
    supportsReasoning: false,
    items: [
      { meter: "characters", unitNanos: 25_000_000_000n, per: PER_MILLION },
    ],
  },
  {
    provider: "google_translate",
    model: "nmt",
    kind: "mt",
    displayName: "Google Cloud Translate (NMT)",
    contextWindowTokens: 0,
    maxOutputTokens: 0,
    canUseImages: false,
    canUseTools: false,
    supportsReasoning: false,
    items: [
      { meter: "characters", unitNanos: 20_000_000_000n, per: PER_MILLION },
    ],
  },
];

const SEARCH_ROUTES: SeedRoute[] = [
  {
    provider: "jina",
    model: "search",
    kind: "search",
    displayName: "Jina Search",
    contextWindowTokens: 0,
    maxOutputTokens: 0,
    canUseImages: false,
    canUseTools: false,
    supportsReasoning: false,
    items: [{ meter: "tokens", unitNanos: 20_000_000n, per: PER_MILLION }],
  },
  {
    provider: "jina",
    model: "reader",
    kind: "search",
    displayName: "Jina Reader",
    contextWindowTokens: 0,
    maxOutputTokens: 0,
    canUseImages: false,
    canUseTools: false,
    supportsReasoning: false,
    items: [{ meter: "tokens", unitNanos: 20_000_000n, per: PER_MILLION }],
  },
  {
    provider: "tavily",
    model: "search",
    kind: "search",
    displayName: "Tavily Search",
    contextWindowTokens: 0,
    maxOutputTokens: 0,
    canUseImages: false,
    canUseTools: false,
    supportsReasoning: false,
    items: [{ meter: "requests", unitNanos: 8_000_000n, per: 1n }],
  },
  {
    provider: "tavily",
    model: "extract",
    kind: "search",
    displayName: "Tavily Extract",
    contextWindowTokens: 0,
    maxOutputTokens: 0,
    canUseImages: false,
    canUseTools: false,
    supportsReasoning: false,
    items: [{ meter: "requests", unitNanos: 8_000_000n, per: 1n }],
  },
  {
    provider: "brave",
    model: "search",
    kind: "search",
    displayName: "Brave Web Search",
    contextWindowTokens: 0,
    maxOutputTokens: 0,
    canUseImages: false,
    canUseTools: false,
    supportsReasoning: false,
    items: [{ meter: "requests", unitNanos: 5_000_000n, per: 1n }],
  },
  {
    provider: "serper",
    model: "search",
    kind: "search",
    displayName: "Serper Google Search",
    contextWindowTokens: 0,
    maxOutputTokens: 0,
    canUseImages: false,
    canUseTools: false,
    supportsReasoning: false,
    items: [{ meter: "requests", unitNanos: 1_000_000n, per: 1n }],
  },
];

const db = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
});

async function main() {
  try {
    const seededRoutes = await seedModelRoutes();
    const tycoProductId = await seedTycoProduct(seededRoutes);

    console.log(`TYCO_PRODUCT_ID=${tycoProductId}`);
    console.log(`TYCO_LLM_FEATURE_ID=${TYCO_LLM_FEATURE_ID}`);
    console.log(`TYCO_STT_FEATURE_ID=${TYCO_STT_FEATURE_ID}`);
    console.log(`TYCO_MT_FEATURE_ID=${TYCO_MT_FEATURE_ID}`);
    console.log(`TYCO_WEB_SEARCH_FEATURE_ID=${TYCO_WEB_SEARCH_FEATURE_ID}`);
    console.log(`TYCO_WEB_FETCH_FEATURE_ID=${TYCO_WEB_FETCH_FEATURE_ID}`);

    if (process.env.NODE_ENV !== "production") {
      await seedDevApiKey(
        tycoProductId,
        TYCO_DEV_BILLING_API_KEY,
        "TyCo Dev Gateway Key",
      );
      const demoProductId = await seedDemoSandbox(seededRoutes);
      await grantOnce(
        tycoProductId,
        TYCO_CREDIT_RATE_ID,
        DEV_ACCOUNT_ID,
        "seed:tyco:dev-account:initial-grant",
        INITIAL_GRANT_MILLI,
      );
      console.log(`DEV_PRODUCT_ID=${demoProductId}`);
      console.log(`DEV_ACCOUNT_ID=${DEV_ACCOUNT_ID}`);
      console.log(`BILLING_API_KEY=${TYCO_DEV_BILLING_API_KEY}`);
      console.log(`DEMO_BILLING_API_KEY=${DEMO_DEV_BILLING_API_KEY}`);
      console.log(`DEV_LLM_FEATURE_ID=${DEMO_LLM_CHAT_FEATURE_ID}`);
    }
  } finally {
    await db.$disconnect();
  }
}

async function seedModelRoutes() {
  const seededRoutes: Array<{
    id: string;
    provider: string;
    model: string;
    kind: "llm" | "stt" | "mt" | "search";
  }> = [];
  for (const spec of [
    ...LLM_ROUTES,
    ...STT_ROUTES,
    ...MT_ROUTES,
    ...SEARCH_ROUTES,
  ]) {
    const kind = spec.kind ?? "llm";
    const where = {
      provider_model_variant: {
        provider: spec.provider,
        model: spec.model,
        variant: "standard",
      },
    };
    const current = await db.aiModel.findUnique({
      where,
      select: { kind: true, capabilities: true },
    });
    const saved = current?.kind === kind ? current.capabilities : null;
    const existingCapabilities =
      saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
    const capabilities = modelCapabilitiesSchema(kind).parse({
      ...existingCapabilities,
      contextWindowTokens: spec.contextWindowTokens || null,
      maxOutputTokens: spec.maxOutputTokens || null,
      canUseImages: spec.canUseImages,
      canUseTools: spec.canUseTools,
      supportsReasoning: spec.supportsReasoning,
      ...(kind === "search" && !existingCapabilities.operations
        ? { operations: [spec.model === "search" ? "search" : "fetch"] }
        : {}),
    });
    const route = await db.aiModel.upsert({
      where,
      create: {
        provider: spec.provider,
        model: spec.model,
        variant: "standard",
        kind,
        displayName: spec.displayName,
        capabilities,
      },
      update: {
        kind,
        displayName: spec.displayName,
        capabilities,
      },
    });
    seededRoutes.push({
      id: route.id,
      provider: route.provider,
      model: route.model,
      kind,
    });

    const existingPrice = await db.modelPriceVersion.findUnique({
      where: { modelId_version: { modelId: route.id, version: 1 } },
    });
    if (!existingPrice) {
      const priceVersion = await db.modelPriceVersion.create({
        data: {
          modelId: route.id,
          version: 1,
          source: "seed",
          effectiveFrom: EFFECTIVE_FROM,
          items: {
            create: spec.items.map((item) => ({
              meter: item.meter,
              unitNanos: item.unitNanos,
              per: item.per ?? PER_MILLION,
            })),
          },
        },
      });
      await db.modelPriceVersion.update({
        where: { id: priceVersion.id },
        data: { publishedAt: EFFECTIVE_FROM },
      });
    }
  }
  return seededRoutes;
}

/**
 * Seeds the real TyCo product configuration without any test/demo data.
 * Safe to run in production as the initial baseline for connecting ../tyco.
 */
async function seedTycoProduct(
  seededRoutes: Array<{
    id: string;
    provider: string;
    model: string;
    kind: "llm" | "stt" | "mt" | "search";
  }>,
) {
  const product = await db.product.upsert({
    where: { code: "tyco" },
    create: { id: TYCO_PRODUCT_ID, code: "tyco", name: "TyCo" },
    update: {},
  });
  const productId = product.id;

  await db.creditRateVersion.upsert({
    where: { productId_version: { productId, version: 1 } },
    create: {
      id: TYCO_CREDIT_RATE_ID,
      productId,
      version: 1,
      creditValueMicros: 10_000n, // 1 credit = $0.01
      effectiveFrom: EFFECTIVE_FROM,
      publishedAt: EFFECTIVE_FROM,
    },
    update: {},
  });

  const existingMarkup = await db.markupPolicyVersion.findUnique({
    where: { productId_version: { productId, version: 1 } },
  });
  if (!existingMarkup) {
    await db.markupPolicyVersion.create({
      data: {
        id: TYCO_MARKUP_ID,
        productId,
        version: 1,
        tiers: [{ fromCostNanos: "0", multiplierBps: 15000 }],
        effectiveFrom: EFFECTIVE_FROM,
        publishedAt: EFFECTIVE_FROM,
      },
    });
  }

  for (const route of seededRoutes) {
    await db.productAiModel.upsert({
      where: { productId_modelId: { productId, modelId: route.id } },
      create: { productId, modelId: route.id, isActive: true },
      update: {},
    });
  }

  const defaultLlmRoute = seededRoutes.find((r) => r.kind === "llm");
  const defaultSttRoute = seededRoutes.find(
    (r) => r.kind === "stt" && r.provider === "deepgram",
  );
  const defaultMtRoute = seededRoutes.find(
    (r) => r.kind === "mt" && r.provider === "deepl",
  );
  const defaultSearchRoute = seededRoutes.find(
    (r) => r.kind === "search" && r.provider === "jina" && r.model === "search",
  );
  const defaultFetchRoute = seededRoutes.find(
    (r) => r.kind === "search" && r.provider === "jina" && r.model === "reader",
  );

  await db.productFeature.upsert({
    where: { productId_key: { productId, key: "llm.chat" } },
    create: {
      id: TYCO_LLM_FEATURE_ID,
      productId,
      key: "llm.chat",
      requires: { "ai.enabled": true },
      pricing: "metered",
      status: "active",
      defaultModelId: defaultLlmRoute?.id,
    },
    update: {
      requires: { "ai.enabled": true },
    },
  });

  await db.productFeature.upsert({
    where: { productId_key: { productId, key: "stt.live" } },
    create: {
      id: TYCO_STT_FEATURE_ID,
      productId,
      key: "stt.live",
      requires: { "ai.enabled": true, "stt.live": true },
      pricing: "metered",
      status: "active",
      defaultModelId: defaultSttRoute?.id,
    },
    update: {
      requires: { "ai.enabled": true, "stt.live": true },
    },
  });

  await db.productFeature.upsert({
    where: { productId_key: { productId, key: "mt.translate" } },
    create: {
      id: TYCO_MT_FEATURE_ID,
      productId,
      key: "mt.translate",
      requires: { "ai.enabled": true },
      pricing: "metered",
      status: "active",
      defaultModelId: defaultMtRoute?.id,
    },
    update: {
      requires: { "ai.enabled": true },
    },
  });

  await db.productFeature.upsert({
    where: { productId_key: { productId, key: "web.search" } },
    create: {
      id: TYCO_WEB_SEARCH_FEATURE_ID,
      productId,
      key: "web.search",
      requires: { "ai.enabled": true },
      pricing: "metered",
      status: "active",
      defaultModelId: defaultSearchRoute?.id,
    },
    update: {
      requires: { "ai.enabled": true },
    },
  });

  await db.productFeature.upsert({
    where: { productId_key: { productId, key: "web.fetch" } },
    create: {
      id: TYCO_WEB_FETCH_FEATURE_ID,
      productId,
      key: "web.fetch",
      requires: { "ai.enabled": true },
      pricing: "metered",
      status: "active",
      defaultModelId: defaultFetchRoute?.id,
    },
    update: {
      requires: { "ai.enabled": true },
    },
  });

  const entitlementKeys = [
    {
      key: "ai.enabled",
      type: "bool" as const,
      merge: "or" as const,
      enumValues: [],
      description: "Access to cloud AI features",
    },
    {
      key: "ai.model_tier",
      type: "enum" as const,
      merge: "max" as const,
      enumValues: ["basic", "pro", "top"],
      description: "Maximum AI model tier available to the account",
    },
    {
      key: "stt.live",
      type: "bool" as const,
      merge: "or" as const,
      enumValues: [],
      description: "Access to live speech-to-text",
    },
    {
      key: "byok.allowed",
      type: "bool" as const,
      merge: "or" as const,
      enumValues: [],
      description: "Allows using customer-supplied AI provider keys (BYOK)",
    },
    {
      key: "sync.enabled",
      type: "bool" as const,
      merge: "or" as const,
      enumValues: [],
      description: "Access to cloud sync",
    },
  ];
  for (const item of entitlementKeys) {
    await db.productEntitlementKey.upsert({
      where: { productId_key: { productId, key: item.key } },
      create: { productId, ...item },
      update: {
        type: item.type,
        merge: item.merge,
        enumValues: item.enumValues,
        description: item.description,
      },
    });
  }

  const freePlan = await db.plan.upsert({
    where: { code: "tyco-free" },
    create: {
      id: TYCO_PLAN_FREE_ID,
      code: "tyco-free",
      name: "Free",
      kind: "base",
      visibility: "unlisted",
      productScope: ["tyco"],
      sortOrder: 0,
    },
    update: {},
  });
  await db.planVersion.upsert({
    where: { planId_version: { planId: freePlan.id, version: 1 } },
    create: {
      planId: freePlan.id,
      version: 1,
      creditGrants: { tyco: 0 },
      entitlements: {
        tyco: {
          "ai.enabled": true,
          "ai.model_tier": "top",
          "stt.live": true,
          "byok.allowed": true,
          "sync.enabled": false,
        },
      },
      limits: {
        tyco: [
          {
            scope: "account",
            window: "minute",
            meter: "requests",
            max: "20",
          },
        ],
      },
      effectiveFrom: EFFECTIVE_FROM,
      publishedAt: EFFECTIVE_FROM,
    },
    update: {},
  });

  await db.product.update({
    where: { id: productId },
    data: {
      settings: {
        defaultPlanId: freePlan.id,
        welcomeGrant: {
          creditsMilli: "100000", // 100 credits ($1.00 nominal)
          validityDays: 90,
        },
      },
    },
  });

  const proPlan = await db.plan.upsert({
    where: { code: "tyco-pro" },
    create: {
      id: TYCO_PLAN_PRO_ID,
      code: "tyco-pro",
      name: "Pro",
      kind: "base",
      visibility: "public",
      productScope: ["tyco"],
      sortOrder: 1,
    },
    update: {},
  });
  const proVersion = await db.planVersion.upsert({
    where: { planId_version: { planId: proPlan.id, version: 1 } },
    create: {
      planId: proPlan.id,
      version: 1,
      creditGrants: { tyco: 1_200_000 },
      entitlements: {
        tyco: {
          "ai.enabled": true,
          "ai.model_tier": "top",
          "stt.live": true,
          "byok.allowed": true,
          "sync.enabled": true,
        },
      },
      limits: {
        tyco: [
          {
            scope: "account",
            window: "minute",
            meter: "requests",
            max: "60",
          },
          {
            scope: "account",
            window: "day",
            meter: "credits",
            max: "300000",
          },
        ],
      },
      effectiveFrom: EFFECTIVE_FROM,
      publishedAt: EFFECTIVE_FROM,
    },
    update: {},
  });

  const proOffers = [
    {
      id: TYCO_OFFER_PRO_MONTHLY_ID,
      interval: "month" as const,
      amountMicros: 9_000_000n,
    },
    {
      id: TYCO_OFFER_PRO_YEARLY_ID,
      interval: "year" as const,
      amountMicros: 89_000_000n,
    },
  ];
  for (const offer of proOffers) {
    await db.offer.upsert({
      where: { id: offer.id },
      create: {
        id: offer.id,
        planVersionId: proVersion.id,
        source: "manual",
        interval: offer.interval,
        amountMicros: offer.amountMicros,
        currency: "USD",
        isActive: true,
      },
      update: {},
    });
  }

  const tycoPacks = [
    {
      code: "tyco-pack-900",
      creditsMilli: 900_000n,
      validityDays: 365,
      offerId: TYCO_PACK_900_OFFER_ID,
      amountMicros: 9_000_000n,
    },
    {
      code: "tyco-pack-2500",
      creditsMilli: 2_500_000n,
      validityDays: 365,
      offerId: TYCO_PACK_2500_OFFER_ID,
      amountMicros: 22_000_000n,
    },
  ];
  for (const pack of tycoPacks) {
    const createdPack = await db.creditPack.upsert({
      where: { productId_code: { productId, code: pack.code } },
      create: {
        productId,
        code: pack.code,
        creditsMilli: pack.creditsMilli,
        validityDays: pack.validityDays,
        visibility: "public",
      },
      update: {},
    });
    await db.creditPackOffer.upsert({
      where: { id: pack.offerId },
      create: {
        id: pack.offerId,
        creditPackId: createdPack.id,
        source: "manual",
        amountMicros: pack.amountMicros,
        currency: "USD",
        isActive: true,
      },
      update: {},
    });
  }

  return productId;
}

async function seedDevApiKey(
  productId: string,
  plainKey: string,
  name: string,
) {
  const keyHash = createHash("sha256").update(plainKey).digest("hex");
  await db.productApiKey.upsert({
    where: { keyHash },
    create: {
      productId,
      name,
      keyHash,
      prefix: plainKey.slice(0, 8),
      scopes: [
        "holds:write",
        "wallets:read",
        "entitlements:read",
        "usage:read",
        "credentials:read",
        "byok:write",
      ],
    },
    update: {},
  });
}

/**
 * Seeds a dedicated Demo Sandbox product with rich test data across all
 * admin/customer tables for UI inspection and local development.
 */
async function seedDemoSandbox(
  seededRoutes: Array<{ id: string; provider: string; model: string }>,
) {
  const product = await db.product.upsert({
    where: { code: "demo" },
    create: { id: DEMO_PRODUCT_ID, code: "demo", name: "Demo Sandbox" },
    update: {},
  });
  const productId = product.id;

  const rate = await db.creditRateVersion.upsert({
    where: { productId_version: { productId, version: 1 } },
    create: {
      id: DEMO_CREDIT_RATE_ID,
      productId,
      version: 1,
      creditValueMicros: 10_000n, // 1 credit = $0.01
      effectiveFrom: EFFECTIVE_FROM,
      publishedAt: EFFECTIVE_FROM,
    },
    update: {},
  });

  const existingMarkup = await db.markupPolicyVersion.findUnique({
    where: { productId_version: { productId, version: 1 } },
  });
  if (!existingMarkup) {
    await db.markupPolicyVersion.create({
      data: {
        id: DEMO_MARKUP_ID,
        productId,
        version: 1,
        tiers: [
          { fromCostNanos: "0", multiplierBps: 15000 },
          { fromCostNanos: "100000000", multiplierBps: 13500 },
        ],
        effectiveFrom: EFFECTIVE_FROM,
        publishedAt: EFFECTIVE_FROM,
      },
    });
  }

  await seedDevApiKey(
    productId,
    DEMO_DEV_BILLING_API_KEY,
    "Demo Sandbox Gateway Key",
  );

  for (const route of seededRoutes) {
    await db.productAiModel.upsert({
      where: { productId_modelId: { productId, modelId: route.id } },
      create: { productId, modelId: route.id, isActive: true },
      update: {},
    });
  }

  await seedDemoCatalog(productId, seededRoutes);
  await seedDevAdminAndStaff();
  await grantOnce(
    productId,
    rate.id,
    DEV_ACCOUNT_ID,
    "seed:demo:dev-account:initial-grant",
    INITIAL_GRANT_MILLI,
  );
  const planVersions = await seedDemoPlansAndPacks(productId);
  await seedDemoCustomers(productId, rate.id, planVersions);
  await seedDemoPromotion();
  await seedDemoTasks();
  await seedDemoAuditLogs(productId, seededRoutes[0]?.id);
  await seedDemoUsageEvents(productId, rate.id, seededRoutes);

  return productId;
}

async function seedDemoCatalog(
  productId: string,
  seededRoutes: Array<{ id: string; provider: string; model: string }>,
) {
  await db.productFeature.upsert({
    where: { productId_key: { productId, key: "llm.chat" } },
    create: {
      id: DEMO_LLM_CHAT_FEATURE_ID,
      productId,
      key: "llm.chat",
      pricing: "metered",
      status: "active",
      defaultModelId: seededRoutes[0]?.id,
    },
    update: {},
  });

  await db.productFeature.upsert({
    where: { productId_key: { productId, key: "llm.summarize" } },
    create: {
      id: DEMO_LLM_SUMMARIZE_FEATURE_ID,
      productId,
      key: "llm.summarize",
      pricing: "metered",
      status: "active",
      defaultModelId: seededRoutes[3]?.id ?? seededRoutes[0]?.id,
    },
    update: {},
  });

  await db.productFeature.upsert({
    where: { productId_key: { productId, key: "image.generate" } },
    create: {
      id: DEMO_IMAGE_FEATURE_ID,
      productId,
      key: "image.generate",
      pricing: "fixed",
      status: "active",
    },
    update: {},
  });

  await db.featurePrice.upsert({
    where: {
      featureId_version: { featureId: DEMO_IMAGE_FEATURE_ID, version: 1 },
    },
    create: {
      featureId: DEMO_IMAGE_FEATURE_ID,
      version: 1,
      unit: "image",
      per: 1n,
      creditsMilli: 50_000n, // 50 credits per image
      effectiveFrom: EFFECTIVE_FROM,
      publishedAt: EFFECTIVE_FROM,
    },
    update: {},
  });

  await db.productEntitlementKey.upsert({
    where: { productId_key: { productId, key: "ai.enabled" } },
    create: {
      productId,
      key: "ai.enabled",
      type: "bool",
      merge: "or",
      enumValues: [],
      description: "Access to AI features",
    },
    update: {},
  });

  await db.productEntitlementKey.upsert({
    where: { productId_key: { productId, key: "ai.model_tier" } },
    create: {
      productId,
      key: "ai.model_tier",
      type: "enum",
      merge: "max",
      enumValues: ["basic", "pro", "enterprise"],
      description: "Maximum model tier available to the account",
    },
    update: {},
  });

  await db.productEntitlementKey.upsert({
    where: { productId_key: { productId, key: "byok.allowed" } },
    create: {
      productId,
      key: "byok.allowed",
      type: "bool",
      merge: "or",
      enumValues: [],
      keepOnReadOnly: false,
      description: "Allows using customer-supplied AI provider keys (BYOK)",
    },
    update: {},
  });

  await db.productQuotaKey.upsert({
    where: { productId_key: { productId, key: "projects" } },
    create: {
      productId,
      key: "projects",
      unit: "count",
      overPolicy: { mode: "deny", graceDays: 0 },
    },
    update: {},
  });
}

async function seedDevAdminAndStaff() {
  await db.identity.upsert({
    where: { id: DEV_IDENTITY_ID },
    create: { id: DEV_IDENTITY_ID, displayName: "Dev Admin" },
    update: { displayName: "Dev Admin" },
  });
  await db.identityBinding.upsert({
    where: {
      issuer_subject: { issuer: "dev", subject: "dev-admin@demo.local" },
    },
    create: {
      identityId: DEV_IDENTITY_ID,
      issuer: "dev",
      subject: "dev-admin@demo.local",
    },
    update: {},
  });
  await db.billingAccount.upsert({
    where: { id: DEV_ACCOUNT_ID },
    create: {
      id: DEV_ACCOUNT_ID,
      ownerIdentityId: DEV_IDENTITY_ID,
      personalOwnerId: DEV_IDENTITY_ID,
      email: "dev@example.com",
      locale: "ru",
    },
    update: {},
  });
  await db.staffRole.upsert({
    where: {
      identityId_role: { identityId: DEV_IDENTITY_ID, role: "owner" },
    },
    create: { identityId: DEV_IDENTITY_ID, role: "owner" },
    update: {},
  });
  await db.staffRole.upsert({
    where: {
      identityId_role: { identityId: DEV_IDENTITY_ID, role: "admin" },
    },
    create: { identityId: DEV_IDENTITY_ID, role: "admin" },
    update: {},
  });

  const staffMembers = [
    {
      id: STAFF_ADMIN_ID,
      displayName: "Anna Sokolova",
      subject: "anna.sokolova@demo.local",
      roles: ["admin"] as const,
    },
    {
      id: STAFF_SUPPORT_ID,
      displayName: "Dmitry Volkov",
      subject: "dmitry.volkov@demo.local",
      roles: ["support"] as const,
    },
    {
      id: STAFF_VIEWER_ID,
      displayName: "Elena Morozova",
      subject: "elena.morozova@demo.local",
      roles: ["viewer"] as const,
    },
  ];

  for (const member of staffMembers) {
    await db.identity.upsert({
      where: { id: member.id },
      create: { id: member.id, displayName: member.displayName },
      update: { displayName: member.displayName },
    });
    await db.identityBinding.upsert({
      where: {
        issuer_subject: { issuer: "dev", subject: member.subject },
      },
      create: {
        identityId: member.id,
        issuer: "dev",
        subject: member.subject,
      },
      update: {},
    });
    for (const role of member.roles) {
      await db.staffRole.upsert({
        where: { identityId_role: { identityId: member.id, role } },
        create: { identityId: member.id, role },
        update: {},
      });
    }
  }
}

async function seedDemoPlansAndPacks(productId: string) {
  const plans = [
    {
      id: DEMO_PLAN_STARTER_ID,
      code: "demo-starter",
      name: "Starter",
      sortOrder: 1,
      creditsMilli: 500_000,
      entitlements: { "ai.enabled": true, "ai.model_tier": "basic" },
      display: {
        features: {
          ru: ["Доступ к AI-функциям", "Базовые AI-модели"],
          "en-US": ["AI features access", "Basic AI models"],
        },
      },
      offers: [
        {
          id: DEMO_OFFER_IDS.starterMonthly,
          interval: "month" as const,
          amountMicros: 9_000_000n,
        },
        {
          id: DEMO_OFFER_IDS.starterYearly,
          interval: "year" as const,
          amountMicros: 90_000_000n,
        },
      ],
    },
    {
      id: DEMO_PLAN_PRO_ID,
      code: "demo-pro",
      name: "Pro",
      sortOrder: 2,
      creditsMilli: 2_500_000,
      entitlements: {
        "ai.enabled": true,
        "ai.model_tier": "pro",
        "byok.allowed": true,
      },
      display: {
        features: {
          ru: [
            "Доступ к AI-функциям",
            "Свои API-ключи (BYOK)",
            "Продвинутые модели уровня Pro",
          ],
          "en-US": [
            "AI features access",
            "Bring your own API keys (BYOK)",
            "Pro-tier AI models",
          ],
        },
      },
      offers: [
        {
          id: DEMO_OFFER_IDS.proMonthly,
          interval: "month" as const,
          amountMicros: 29_000_000n,
        },
        {
          id: DEMO_OFFER_IDS.proYearly,
          interval: "year" as const,
          amountMicros: 290_000_000n,
        },
      ],
    },
    {
      id: DEMO_PLAN_TEAM_ID,
      code: "demo-team",
      name: "Team",
      sortOrder: 3,
      creditsMilli: 10_000_000,
      entitlements: {
        "ai.enabled": true,
        "ai.model_tier": "enterprise",
        "byok.allowed": true,
      },
      display: {
        features: {
          ru: [
            "Доступ к AI-функциям",
            "Свои API-ключи (BYOK)",
            "Корпоративные модели уровня Enterprise",
          ],
          "en-US": [
            "AI features access",
            "Bring your own API keys (BYOK)",
            "Enterprise-tier AI models",
          ],
        },
      },
      offers: [
        {
          id: DEMO_OFFER_IDS.teamMonthly,
          interval: "month" as const,
          amountMicros: 99_000_000n,
        },
      ],
    },
  ];

  const versionIds: Record<string, string> = {};

  for (const spec of plans) {
    const plan = await db.plan.upsert({
      where: { code: spec.code },
      create: {
        id: spec.id,
        code: spec.code,
        name: spec.name,
        kind: "base",
        productScope: ["demo"],
        sortOrder: spec.sortOrder,
        display: spec.display,
      },
      update: {
        display: spec.display,
      },
    });
    const planVersion = await db.planVersion.upsert({
      where: { planId_version: { planId: plan.id, version: 1 } },
      create: {
        planId: plan.id,
        version: 1,
        entitlements: { demo: spec.entitlements },
        creditGrants: { demo: spec.creditsMilli },
        effectiveFrom: EFFECTIVE_FROM,
        publishedAt: EFFECTIVE_FROM,
      },
      update: {},
    });
    versionIds[spec.code] = planVersion.id;

    for (const offer of spec.offers) {
      await db.offer.upsert({
        where: { id: offer.id },
        create: {
          id: offer.id,
          planVersionId: planVersion.id,
          source: "manual",
          interval: offer.interval,
          amountMicros: offer.amountMicros,
          currency: "USD",
          isActive: true,
        },
        update: {},
      });
    }
  }

  const packs = [
    {
      code: "pack-500",
      creditsMilli: 500_000n,
      validityDays: 365,
      offerId: DEMO_PACK_OFFER_IDS.pack500,
      amountMicros: 5_000_000n,
    },
    {
      code: "pack-2000",
      creditsMilli: 2_000_000n,
      validityDays: 365,
      offerId: DEMO_PACK_OFFER_IDS.pack2000,
      amountMicros: 18_000_000n,
    },
    {
      code: "pack-10000",
      creditsMilli: 10_000_000n,
      validityDays: 365,
      offerId: DEMO_PACK_OFFER_IDS.pack10000,
      amountMicros: 80_000_000n,
    },
  ];
  for (const pack of packs) {
    const createdPack = await db.creditPack.upsert({
      where: { productId_code: { productId, code: pack.code } },
      create: {
        productId,
        code: pack.code,
        creditsMilli: pack.creditsMilli,
        validityDays: pack.validityDays,
      },
      update: {},
    });
    await db.creditPackOffer.upsert({
      where: { id: pack.offerId },
      create: {
        id: pack.offerId,
        creditPackId: createdPack.id,
        source: "manual",
        amountMicros: pack.amountMicros,
        currency: "USD",
        isActive: true,
      },
      update: {},
    });
  }

  return versionIds;
}

async function seedDemoCustomers(
  productId: string,
  creditRateVersionId: string,
  planVersions: Record<string, string>,
) {
  const now = new Date();
  const periodEnd = new Date(now.getTime() + 30 * 24 * 3_600_000);

  await db.identity.upsert({
    where: { id: CUSTOMER_1_IDENTITY_ID },
    create: { id: CUSTOMER_1_IDENTITY_ID, displayName: "Alexey Kuznetsov" },
    update: {},
  });
  await db.billingAccount.upsert({
    where: { id: CUSTOMER_1_ACCOUNT_ID },
    create: {
      id: CUSTOMER_1_ACCOUNT_ID,
      kind: "personal",
      ownerIdentityId: CUSTOMER_1_IDENTITY_ID,
      personalOwnerId: CUSTOMER_1_IDENTITY_ID,
      email: "alexey.kuznetsov@example.com",
      locale: "ru",
    },
    update: {},
  });
  await grantOnce(
    productId,
    creditRateVersionId,
    CUSTOMER_1_ACCOUNT_ID,
    "seed:demo:customer-1:initial-grant",
    500_000n,
  );
  if (planVersions["demo-starter"]) {
    await db.subscription.upsert({
      where: {
        source_externalSubscriptionId: {
          source: "manual",
          externalSubscriptionId: "seed:demo:sub:customer-1",
        },
      },
      create: {
        accountId: CUSTOMER_1_ACCOUNT_ID,
        planVersionId: planVersions["demo-starter"],
        offerId: DEMO_OFFER_IDS.starterMonthly,
        source: "manual",
        externalSubscriptionId: "seed:demo:sub:customer-1",
        status: "active",
        currentPeriodStart: now,
        currentPeriodEnd: periodEnd,
      },
      update: {},
    });
  }

  await db.identity.upsert({
    where: { id: CUSTOMER_2_IDENTITY_ID },
    create: { id: CUSTOMER_2_IDENTITY_ID, displayName: "Sarah Chen" },
    update: {},
  });
  await db.billingAccount.upsert({
    where: { id: CUSTOMER_2_ACCOUNT_ID },
    create: {
      id: CUSTOMER_2_ACCOUNT_ID,
      kind: "personal",
      ownerIdentityId: CUSTOMER_2_IDENTITY_ID,
      personalOwnerId: CUSTOMER_2_IDENTITY_ID,
      email: "sarah.chen@example.com",
      locale: "en-US",
    },
    update: {},
  });
  await grantOnce(
    productId,
    creditRateVersionId,
    CUSTOMER_2_ACCOUNT_ID,
    "seed:demo:customer-2:initial-grant",
    250_000n,
  );
  if (planVersions["demo-pro"]) {
    await db.subscription.upsert({
      where: {
        source_externalSubscriptionId: {
          source: "manual",
          externalSubscriptionId: "seed:demo:sub:customer-2",
        },
      },
      create: {
        accountId: CUSTOMER_2_ACCOUNT_ID,
        planVersionId: planVersions["demo-pro"],
        offerId: DEMO_OFFER_IDS.proMonthly,
        source: "manual",
        externalSubscriptionId: "seed:demo:sub:customer-2",
        status: "active",
        currentPeriodStart: now,
        currentPeriodEnd: periodEnd,
      },
      update: {},
    });
  }

  await db.billingAccount.upsert({
    where: { id: CUSTOMER_3_ACCOUNT_ID },
    create: {
      id: CUSTOMER_3_ACCOUNT_ID,
      kind: "team",
      productId,
      externalRef: "org_acme_studio",
      email: "team@acme.studio",
      locale: "en-US",
    },
    update: {},
  });
  await grantOnce(
    productId,
    creditRateVersionId,
    CUSTOMER_3_ACCOUNT_ID,
    "seed:demo:customer-3:initial-grant",
    2_500_000n,
  );
  if (planVersions["demo-team"]) {
    await db.subscription.upsert({
      where: {
        source_externalSubscriptionId: {
          source: "manual",
          externalSubscriptionId: "seed:demo:sub:customer-3",
        },
      },
      create: {
        accountId: CUSTOMER_3_ACCOUNT_ID,
        planVersionId: planVersions["demo-team"],
        offerId: DEMO_OFFER_IDS.teamMonthly,
        source: "manual",
        externalSubscriptionId: "seed:demo:sub:customer-3",
        status: "active",
        currentPeriodStart: now,
        currentPeriodEnd: periodEnd,
      },
      update: {},
    });
  }
}

async function seedDemoPromotion() {
  await db.promotion.upsert({
    where: { code: "WELCOME20" },
    create: {
      code: "WELCOME20",
      kind: "grant",
      rules: { productCode: "demo", bonusCreditsMilli: "200000" },
      maxRedemptions: 1000,
      maxPerAccount: 1,
    },
    update: {},
  });
}

async function seedDemoTasks() {
  const now = new Date();
  await db.adminTask.upsert({
    where: { dedupeKey: "seed:demo:metering:overrun-1" },
    create: {
      kind: "metering_discrepancy",
      dedupeKey: "seed:demo:metering:overrun-1",
      accountId: CUSTOMER_1_ACCOUNT_ID,
      status: "open",
      details: {
        isLate: false,
        reservedMilli: "5000",
        chargedMilli: "8420",
        debtMilli: "0",
      },
    },
    update: {},
  });
  await db.adminTask.upsert({
    where: { dedupeKey: "seed:demo:gateway:unknown-2" },
    create: {
      kind: "gateway_reconciliation",
      dedupeKey: "seed:demo:gateway:unknown-2",
      accountId: CUSTOMER_2_ACCOUNT_ID,
      status: "open",
      details: {
        reason: "provider_outcome_unknown",
        provider: "anthropic",
        model: "claude-sonnet-4-20250514",
      },
    },
    update: {},
  });
  await db.adminTask.upsert({
    where: { dedupeKey: "seed:demo:metering:resolved-3" },
    create: {
      kind: "metering_discrepancy",
      dedupeKey: "seed:demo:metering:resolved-3",
      accountId: CUSTOMER_3_ACCOUNT_ID,
      status: "resolved",
      resolvedAt: now,
      details: {
        isLate: true,
        reservedMilli: "12000",
        chargedMilli: "12000",
        debtMilli: "0",
      },
    },
    update: {},
  });
}

async function seedDemoAuditLogs(productId: string, firstRouteId?: string) {
  const baseTime = Date.now();
  const entries = [
    {
      id: AUDIT_IDS[0],
      actorIdentityId: DEV_IDENTITY_ID,
      action: "updateProduct",
      targetType: "product",
      targetId: productId,
      after: { id: productId, name: "Demo Sandbox", code: "demo" },
      createdAt: new Date(baseTime - 3_600_000 * 6),
    },
    {
      id: AUDIT_IDS[1],
      actorIdentityId: STAFF_ADMIN_ID,
      action: "plan",
      targetType: "plan",
      targetId: DEMO_PLAN_PRO_ID,
      after: { id: DEMO_PLAN_PRO_ID, code: "demo-pro", name: "Pro" },
      createdAt: new Date(baseTime - 3_600_000 * 5),
    },
    ...(firstRouteId
      ? [
          {
            id: AUDIT_IDS[2],
            actorIdentityId: STAFF_ADMIN_ID,
            action: "route",
            targetType: "route",
            targetId: firstRouteId,
            after: {
              id: firstRouteId,
              provider: "google",
              model: "gemini-2.5-flash",
            },
            createdAt: new Date(baseTime - 3_600_000 * 4),
          },
        ]
      : []),
    {
      id: AUDIT_IDS[3],
      actorIdentityId: STAFF_SUPPORT_ID,
      action: "credits.grant",
      targetType: "CreditOperation",
      targetId: CUSTOMER_1_ACCOUNT_ID,
      after: {
        accountId: CUSTOMER_1_ACCOUNT_ID,
        productId,
        amountMilli: "500000",
      },
      createdAt: new Date(baseTime - 3_600_000 * 3),
    },
    {
      id: AUDIT_IDS[4],
      actorIdentityId: STAFF_SUPPORT_ID,
      action: "resolveTask",
      targetType: "task",
      targetId: "seed:demo:metering:resolved-3",
      after: { status: "resolved" },
      createdAt: new Date(baseTime - 3_600_000 * 2),
    },
    {
      id: AUDIT_IDS[5],
      actorIdentityId: DEV_IDENTITY_ID,
      action: "updateStaff",
      targetType: "staff",
      targetId: STAFF_SUPPORT_ID,
      after: { displayName: "Dmitry Volkov", roles: ["support"] },
      createdAt: new Date(baseTime - 3_600_000),
    },
  ];

  for (const entry of entries) {
    await db.adminAuditLog.upsert({
      where: { id: entry.id },
      create: entry,
      update: {},
    });
  }
}

async function seedDemoUsageEvents(
  productId: string,
  creditRateVersionId: string,
  routes: Array<{ id: string; provider: string; model: string }>,
) {
  const now = Date.now();
  const samples = [
    {
      id: USAGE_IDS[0],
      accountId: DEV_ACCOUNT_ID,
      featureId: DEMO_LLM_CHAT_FEATURE_ID,
      route: routes[0],
      inputTokens: 12_400n,
      outputTokens: 3_200n,
      costNanos: 11_720_000n,
      creditsChargedMilli: 1_758n,
      offsetMs: 3_600_000 * 4,
    },
    {
      id: USAGE_IDS[1],
      accountId: CUSTOMER_1_ACCOUNT_ID,
      featureId: DEMO_LLM_CHAT_FEATURE_ID,
      route: routes[1] ?? routes[0],
      inputTokens: 45_000n,
      outputTokens: 8_500n,
      costNanos: 11_850_000n,
      creditsChargedMilli: 1_778n,
      offsetMs: 3_600_000 * 3,
    },
    {
      id: USAGE_IDS[2],
      accountId: CUSTOMER_2_ACCOUNT_ID,
      featureId: DEMO_LLM_CHAT_FEATURE_ID,
      route: routes[6] ?? routes[0],
      inputTokens: 18_000n,
      outputTokens: 4_100n,
      costNanos: 115_500_000n,
      creditsChargedMilli: 17_325n,
      offsetMs: 3_600_000 * 2,
    },
    {
      id: USAGE_IDS[3],
      accountId: CUSTOMER_3_ACCOUNT_ID,
      featureId: DEMO_LLM_SUMMARIZE_FEATURE_ID,
      route: routes[3] ?? routes[0],
      inputTokens: 80_000n,
      outputTokens: 15_000n,
      costNanos: 38_100_000n,
      creditsChargedMilli: 5_715n,
      offsetMs: 3_600_000,
    },
  ];

  const dayMs = 86_400_000;
  const todayUtc = Math.floor(now / dayMs) * dayMs;
  const dailyRequests = [2, 3, 4, 3, 3, 1, 1];
  const history = [];
  for (let daysAgo = 0; daysAgo < 30; daysAgo++) {
    const dayStart = todayUtc - daysAgo * dayMs;
    const requestCount = dailyRequests[daysAgo % dailyRequests.length]!;
    for (let request = 0; request < requestCount; request++) {
      const sample = samples[(daysAgo + request) % samples.length]!;
      const size = BigInt(1 + ((daysAgo * 7 + request * 3) % 10));
      const costNanos = sample.costNanos * size;
      const multiplierBps = costNanos >= 100_000_000n ? 13_500n : 15_000n;
      const nanoBpsPerMilliCredit = 10_000n * 10_000n;
      const sequence = daysAgo * dailyRequests.length + request;
      const idSuffix = sequence.toString(16).padStart(12, "0");
      const timestamp = dayStart + (request + 1) * 3_600_000;
      history.push({
        ...sample,
        id: `0193a000-0001-7000-8000-${idSuffix}`,
        inputTokens: sample.inputTokens * size,
        outputTokens: sample.outputTokens * size,
        costNanos,
        creditsChargedMilli:
          (costNanos * multiplierBps + nanoBpsPerMilliCredit - 1n) /
          nanoBpsPerMilliCredit,
        offsetMs: now - Math.min(now, timestamp),
      });
    }
  }

  const events = [...samples, ...history].flatMap((sample) => {
    if (!sample.route) return [];
    return [
      {
        id: sample.id,
        accountId: sample.accountId,
        productId,
        featureId: sample.featureId,
        modelId: sample.route.id,
        provider: sample.route.provider,
        model: sample.route.model,
        inputTokens: sample.inputTokens,
        outputTokens: sample.outputTokens,
        costNanos: sample.costNanos,
        costSource: "route_price",
        creditRateVersionId,
        markupPolicyVersionId: DEMO_MARKUP_ID,
        creditsChargedMilli: sample.creditsChargedMilli,
        status: "ok" as const,
        idempotencyKey: `seed:demo:usage:${sample.id}`,
        occurredAt: new Date(now - sample.offsetMs),
      },
    ];
  });

  await db.usageEvent.createMany({ data: events, skipDuplicates: true });
}

async function grantOnce(
  productId: string,
  creditRateVersionId: string,
  accountId: string,
  operationKey: string,
  amount: bigint,
) {
  await db.$transaction(async (tx) => {
    const exists = await tx.creditOperation.findUnique({
      where: { productId_operationKey: { productId, operationKey } },
    });
    if (exists) return;
    const wallet = await tx.creditWallet.upsert({
      where: { accountId_productId: { accountId, productId } },
      create: { accountId, productId },
      update: {},
    });
    const operation = await tx.creditOperation.create({
      data: {
        accountId,
        productId,
        kind: "grant",
        operationKey,
        walletSeq: wallet.lastOperationSeq + 1n,
        balanceAfterMilli: wallet.balanceMilli + amount,
        debtAfterMilli: wallet.debtMilli,
        meta: {
          accountId,
          amountMilli: amount.toString(),
          creditRateVersionId,
        },
      },
    });
    const bucket = await tx.creditBucket.create({
      data: {
        accountId,
        productId,
        kind: "compensation",
        grantedMilli: amount,
        remainingMilli: amount,
        creditRateVersionId,
        sourceType: "manual",
        sourceId: operation.id,
        operationId: operation.id,
      },
    });
    await tx.creditLedgerEntry.create({
      data: {
        accountId,
        productId,
        operationId: operation.id,
        bucketId: bucket.id,
        amountMilli: amount,
        reason: "adjustment",
      },
    });
    await tx.creditWallet.update({
      where: { accountId_productId: { accountId, productId } },
      data: {
        balanceMilli: { increment: amount },
        lastOperationSeq: { increment: 1 },
        version: { increment: 1 },
      },
    });
  });
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
