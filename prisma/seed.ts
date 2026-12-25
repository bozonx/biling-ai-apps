import "dotenv/config";
import { createHash } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../apps/api/src/generated/prisma/client.js";

// Fixed ids so local .env can reference them (see .env.example).
const PRODUCT_ID = "0193a000-0000-7000-8000-000000000001";
const DEV_ACCOUNT_ID = "0193a000-0000-7000-8000-000000000002";
const CREDIT_RATE_ID = "0193a000-0000-7000-8000-000000000003";
const DEV_IDENTITY_ID = "0193a000-0000-7000-8000-000000000004";
const DEV_LLM_FEATURE_ID = "0193a000-0000-7000-8000-000000000005";
const DEV_MARKUP_ID = "0193a000-0000-7000-8000-000000000006";
const INITIAL_GRANT_MILLI = 1_000_000n; // 1000 credits
const GRANT_KEY = "seed:dev-account:initial-grant";
const DEV_BILLING_API_KEY = "tyco_dev_billing_key_local";
const EFFECTIVE_FROM = new Date("2026-01-01T00:00:00Z");
const PER_MILLION = 1_000_000n;

interface SeedRoute {
  provider: string;
  model: string;
  items: Array<{ meter: string; unitNanos: bigint }>;
}

const DEV_LLM_ROUTES: SeedRoute[] = [
  {
    provider: "google",
    model: "gemini-2.5-flash",
    items: [
      { meter: "input_tokens", unitNanos: 300_000_000n },
      { meter: "cached_input_tokens", unitNanos: 75_000_000n },
      { meter: "output_tokens", unitNanos: 2_500_000_000n },
    ],
  },
  {
    provider: "openrouter",
    model: "openai/gpt-4o-mini",
    items: [
      { meter: "input_tokens", unitNanos: 150_000_000n },
      { meter: "cached_input_tokens", unitNanos: 75_000_000n },
      { meter: "output_tokens", unitNanos: 600_000_000n },
    ],
  },
  {
    provider: "deepseek",
    model: "deepseek-chat",
    items: [
      { meter: "input_tokens", unitNanos: 270_000_000n },
      { meter: "cached_input_tokens", unitNanos: 70_000_000n },
      { meter: "output_tokens", unitNanos: 1_100_000_000n },
    ],
  },
  {
    provider: "deepseek",
    model: "deepseek-reasoner",
    items: [
      { meter: "input_tokens", unitNanos: 550_000_000n },
      { meter: "cached_input_tokens", unitNanos: 140_000_000n },
      { meter: "output_tokens", unitNanos: 2_190_000_000n },
    ],
  },
  {
    provider: "openai",
    model: "gpt-4o-mini",
    items: [
      { meter: "input_tokens", unitNanos: 150_000_000n },
      { meter: "cached_input_tokens", unitNanos: 75_000_000n },
      { meter: "output_tokens", unitNanos: 600_000_000n },
    ],
  },
  {
    provider: "anthropic",
    model: "claude-sonnet-4-20250514",
    items: [
      { meter: "input_tokens", unitNanos: 3_000_000_000n },
      { meter: "cached_input_tokens", unitNanos: 300_000_000n },
      { meter: "cache_write_tokens", unitNanos: 3_750_000_000n },
      { meter: "output_tokens", unitNanos: 15_000_000_000n },
    ],
  },
];

const db = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
});

async function main() {
  try {
    const product = await db.product.upsert({
      where: { code: "tyco" },
      create: { id: PRODUCT_ID, code: "tyco", name: "TyCo" },
      update: {},
    });
    const productId = product.id;

    const rate = await db.creditRateVersion.upsert({
      where: { productId_version: { productId, version: 1 } },
      create: {
        id: CREDIT_RATE_ID,
        productId,
        version: 1,
        creditValueMicros: 10_000n, // 1 credit = $0.01
        effectiveFrom: EFFECTIVE_FROM,
        publishedAt: EFFECTIVE_FROM,
      },
      update: {},
    });

    if (process.env.NODE_ENV !== "production") {
      await db.identity.upsert({
        where: { id: DEV_IDENTITY_ID },
        create: { id: DEV_IDENTITY_ID },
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
          identityId_role: { identityId: DEV_IDENTITY_ID, role: "admin" },
        },
        create: { identityId: DEV_IDENTITY_ID, role: "admin" },
        update: {},
      });
      await grantOnce(productId, rate.id);
      await seedDevLlmCatalog(productId);
    }

    console.log(`DEV_PRODUCT_ID=${productId}`);
    console.log(`DEV_ACCOUNT_ID=${DEV_ACCOUNT_ID}`);
    if (process.env.NODE_ENV !== "production") {
      console.log(`BILLING_API_KEY=${DEV_BILLING_API_KEY}`);
      console.log(`DEV_LLM_FEATURE_ID=${DEV_LLM_FEATURE_ID}`);
    }
  } finally {
    await db.$disconnect();
  }
}

async function seedDevLlmCatalog(productId: string) {
  const keyHash = createHash("sha256")
    .update(DEV_BILLING_API_KEY)
    .digest("hex");
  await db.productApiKey.upsert({
    where: { keyHash },
    create: {
      productId,
      name: "TyCo Dev Gateway Key",
      keyHash,
      prefix: DEV_BILLING_API_KEY.slice(0, 8),
      scopes: [
        "holds:write",
        "wallets:read",
        "entitlements:read",
        "usage:read",
      ],
    },
    update: {},
  });

  const existingMarkup = await db.markupPolicyVersion.findUnique({
    where: { productId_version: { productId, version: 1 } },
  });
  if (!existingMarkup) {
    await db.markupPolicyVersion.create({
      data: {
        id: DEV_MARKUP_ID,
        productId,
        version: 1,
        tiers: [{ fromCostNanos: "0", multiplierBps: 15000 }],
        effectiveFrom: EFFECTIVE_FROM,
        publishedAt: EFFECTIVE_FROM,
      },
    });
  }

  let defaultRouteId: string | undefined;
  for (const spec of DEV_LLM_ROUTES) {
    const route = await db.modelRoute.upsert({
      where: {
        provider_model_variant: {
          provider: spec.provider,
          model: spec.model,
          variant: "standard",
        },
      },
      create: {
        provider: spec.provider,
        model: spec.model,
        variant: "standard",
        kind: "llm",
      },
      update: {},
    });
    if (!defaultRouteId) defaultRouteId = route.id;

    await db.productModelRoute.upsert({
      where: { productId_routeId: { productId, routeId: route.id } },
      create: { productId, routeId: route.id, isActive: true },
      update: {},
    });

    const existingPrice = await db.routePriceVersion.findUnique({
      where: { routeId_version: { routeId: route.id, version: 1 } },
    });
    if (!existingPrice) {
      const priceVersion = await db.routePriceVersion.create({
        data: {
          routeId: route.id,
          version: 1,
          source: "seed",
          effectiveFrom: EFFECTIVE_FROM,
          items: {
            create: spec.items.map((item) => ({
              meter: item.meter,
              unitNanos: item.unitNanos,
              per: PER_MILLION,
            })),
          },
        },
      });
      await db.routePriceVersion.update({
        where: { id: priceVersion.id },
        data: { publishedAt: EFFECTIVE_FROM },
      });
    }
  }

  await db.productFeature.upsert({
    where: { productId_key: { productId, key: "llm.chat" } },
    create: {
      id: DEV_LLM_FEATURE_ID,
      productId,
      key: "llm.chat",
      pricing: "metered",
      status: "active",
      defaultRouteId,
    },
    update: {},
  });
}

async function grantOnce(productId: string, creditRateVersionId: string) {
  await db.$transaction(async (tx) => {
    const exists = await tx.creditOperation.findUnique({
      where: { productId_operationKey: { productId, operationKey: GRANT_KEY } },
    });
    if (exists) return;
    const accountId = DEV_ACCOUNT_ID;
    const wallet = await tx.creditWallet.upsert({
      where: { accountId_productId: { accountId, productId } },
      create: { accountId, productId },
      update: {},
    });
    const amount = INITIAL_GRANT_MILLI;
    const operation = await tx.creditOperation.create({
      data: {
        accountId,
        productId,
        kind: "grant",
        operationKey: GRANT_KEY,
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
