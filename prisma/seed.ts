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

// Additional seed IDs for local development
const STAFF_ADMIN_ID = "0193a000-0000-7000-8000-000000000011";
const STAFF_SUPPORT_ID = "0193a000-0000-7000-8000-000000000012";
const STAFF_VIEWER_ID = "0193a000-0000-7000-8000-000000000013";

const CUSTOMER_1_IDENTITY_ID = "0193a000-0000-7000-8000-000000000021";
const CUSTOMER_1_ACCOUNT_ID = "0193a000-0000-7000-8000-000000000022";
const CUSTOMER_2_IDENTITY_ID = "0193a000-0000-7000-8000-000000000023";
const CUSTOMER_2_ACCOUNT_ID = "0193a000-0000-7000-8000-000000000024";
const CUSTOMER_3_ACCOUNT_ID = "0193a000-0000-7000-8000-000000000025";

const PLAN_STARTER_ID = "0193a000-0000-7000-8000-000000000031";
const PLAN_PRO_ID = "0193a000-0000-7000-8000-000000000032";

const AUDIT_IDS = [
  "0193a000-0000-7000-8000-000000000041",
  "0193a000-0000-7000-8000-000000000042",
  "0193a000-0000-7000-8000-000000000043",
  "0193a000-0000-7000-8000-000000000044",
  "0193a000-0000-7000-8000-000000000045",
  "0193a000-0000-7000-8000-000000000046",
] as const;

const USAGE_IDS = [
  "0193a000-0000-7000-8000-000000000051",
  "0193a000-0000-7000-8000-000000000052",
  "0193a000-0000-7000-8000-000000000053",
  "0193a000-0000-7000-8000-000000000054",
] as const;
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
        create: { id: DEV_IDENTITY_ID, displayName: "Dev Admin" },
        update: { displayName: "Dev Admin" },
      });
      await db.identityBinding.upsert({
        where: {
          issuer_subject: { issuer: "dev", subject: "dev-admin@tyco.local" },
        },
        create: {
          identityId: DEV_IDENTITY_ID,
          issuer: "dev",
          subject: "dev-admin@tyco.local",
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
      await grantOnce(
        productId,
        rate.id,
        DEV_ACCOUNT_ID,
        GRANT_KEY,
        INITIAL_GRANT_MILLI,
      );
      const seededRoutes = await seedDevLlmCatalog(productId);
      await seedDevStaff();
      await seedDevCustomers(productId, rate.id);
      await seedDevPlansAndPacks(productId);
      await seedDevTasks();
      await seedDevAuditLogs(productId, seededRoutes[0]?.id);
      await seedDevUsageEvents(productId, rate.id, seededRoutes);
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
  const seededRoutes: Array<{ id: string; provider: string; model: string }> =
    [];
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
    seededRoutes.push({
      id: route.id,
      provider: route.provider,
      model: route.model,
    });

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
  return seededRoutes;
}

async function seedDevStaff() {
  const staffMembers = [
    {
      id: STAFF_ADMIN_ID,
      displayName: "Anna Sokolova",
      subject: "anna.sokolova@tyco.local",
      roles: ["admin"] as const,
    },
    {
      id: STAFF_SUPPORT_ID,
      displayName: "Dmitry Volkov",
      subject: "dmitry.volkov@tyco.local",
      roles: ["support"] as const,
    },
    {
      id: STAFF_VIEWER_ID,
      displayName: "Elena Morozova",
      subject: "elena.morozova@tyco.local",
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

async function seedDevCustomers(
  productId: string,
  creditRateVersionId: string,
) {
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
    "seed:customer-1:initial-grant",
    500_000n,
  );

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
    "seed:customer-2:initial-grant",
    250_000n,
  );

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
    "seed:customer-3:initial-grant",
    2_500_000n,
  );
}

async function seedDevPlansAndPacks(productId: string) {
  const plans = [
    {
      id: PLAN_STARTER_ID,
      code: "starter",
      name: "Starter",
      sortOrder: 1,
      creditsMilli: 500_000,
    },
    {
      id: PLAN_PRO_ID,
      code: "pro",
      name: "Pro",
      sortOrder: 2,
      creditsMilli: 2_500_000,
    },
  ];

  for (const spec of plans) {
    const plan = await db.plan.upsert({
      where: { code: spec.code },
      create: {
        id: spec.id,
        code: spec.code,
        name: spec.name,
        kind: "base",
        productScope: ["tyco"],
        sortOrder: spec.sortOrder,
      },
      update: {},
    });
    await db.planVersion.upsert({
      where: { planId_version: { planId: plan.id, version: 1 } },
      create: {
        planId: plan.id,
        version: 1,
        creditGrants: { tyco: spec.creditsMilli },
        effectiveFrom: EFFECTIVE_FROM,
        publishedAt: EFFECTIVE_FROM,
      },
      update: {},
    });
  }

  const packs = [
    { code: "pack-500", creditsMilli: 500_000n, validityDays: 365 },
    { code: "pack-2000", creditsMilli: 2_000_000n, validityDays: 365 },
  ];
  for (const pack of packs) {
    await db.creditPack.upsert({
      where: { productId_code: { productId, code: pack.code } },
      create: {
        productId,
        code: pack.code,
        creditsMilli: pack.creditsMilli,
        validityDays: pack.validityDays,
      },
      update: {},
    });
  }
}

async function seedDevTasks() {
  const now = new Date();
  await db.adminTask.upsert({
    where: { dedupeKey: "seed:metering:overrun-1" },
    create: {
      kind: "metering_discrepancy",
      dedupeKey: "seed:metering:overrun-1",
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
    where: { dedupeKey: "seed:gateway:unknown-2" },
    create: {
      kind: "gateway_reconciliation",
      dedupeKey: "seed:gateway:unknown-2",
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
    where: { dedupeKey: "seed:metering:resolved-3" },
    create: {
      kind: "metering_discrepancy",
      dedupeKey: "seed:metering:resolved-3",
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

async function seedDevAuditLogs(productId: string, firstRouteId?: string) {
  const baseTime = Date.now();
  const entries = [
    {
      id: AUDIT_IDS[0],
      actorIdentityId: DEV_IDENTITY_ID,
      action: "updateProduct",
      targetType: "product",
      targetId: productId,
      after: { id: productId, name: "TyCo", code: "tyco" },
      createdAt: new Date(baseTime - 3_600_000 * 6),
    },
    {
      id: AUDIT_IDS[1],
      actorIdentityId: STAFF_ADMIN_ID,
      action: "plan",
      targetType: "plan",
      targetId: PLAN_PRO_ID,
      after: { id: PLAN_PRO_ID, code: "pro", name: "Pro" },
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
      targetId: "seed:metering:resolved-3",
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

async function seedDevUsageEvents(
  productId: string,
  creditRateVersionId: string,
  routes: Array<{ id: string; provider: string; model: string }>,
) {
  const now = Date.now();
  const samples = [
    {
      id: USAGE_IDS[0],
      accountId: DEV_ACCOUNT_ID,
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
      route: routes[5] ?? routes[0],
      inputTokens: 18_000n,
      outputTokens: 4_100n,
      costNanos: 115_500_000n,
      creditsChargedMilli: 17_325n,
      offsetMs: 3_600_000 * 2,
    },
    {
      id: USAGE_IDS[3],
      accountId: CUSTOMER_3_ACCOUNT_ID,
      route: routes[2] ?? routes[0],
      inputTokens: 80_000n,
      outputTokens: 15_000n,
      costNanos: 38_100_000n,
      creditsChargedMilli: 5_715n,
      offsetMs: 3_600_000,
    },
  ];

  for (const s of samples) {
    if (!s.route) continue;
    await db.usageEvent.upsert({
      where: { id: s.id },
      create: {
        id: s.id,
        accountId: s.accountId,
        productId,
        featureId: DEV_LLM_FEATURE_ID,
        routeId: s.route.id,
        provider: s.route.provider,
        model: s.route.model,
        inputTokens: s.inputTokens,
        outputTokens: s.outputTokens,
        costNanos: s.costNanos,
        costSource: "route_price",
        creditRateVersionId,
        markupPolicyVersionId: DEV_MARKUP_ID,
        creditsChargedMilli: s.creditsChargedMilli,
        status: "ok",
        idempotencyKey: `seed:usage:${s.id}`,
        occurredAt: new Date(now - s.offsetMs),
      },
      update: {},
    });
  }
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
