import type { Database } from "./database.js";

const ACTION_TARGET_TYPE: Record<string, string> = {
  product: "product",
  updateProduct: "product",
  plan: "plan",
  updatePlan: "plan",
  version: "planVersion",
  publish: "planVersion",
  endVersion: "planVersion",
  revokeVersion: "planVersion",
  aiModel: "aiModel",
  updateAiModel: "aiModel",
  productAiModel: "productAiModel",
  productAiModelsBatch: "productAiModel",
  updateProductAiModel: "productAiModel",
  modelPrice: "modelPrice",
  updateModelPrice: "modelPrice",
  pricingSync: "aiModel",
  feature: "feature",
  updateFeature: "feature",
  price: "price",
  updatePrice: "price",
  rate: "rate",
  updateRate: "rate",
  markup: "markup",
  updateMarkup: "markup",
  limitPolicy: "limitPolicy",
  updateLimitPolicy: "limitPolicy",
  entitlementKey: "entitlementKey",
  updateEntitlementKey: "entitlementKey",
  creditPack: "creditPack",
  updateCreditPack: "creditPack",
  quotaKey: "quotaKey",
  updateQuotaKey: "quotaKey",
  webhookEndpoint: "webhookEndpoint",
  updateWebhookEndpoint: "webhookEndpoint",
  "webhookEndpoint.rotateSecret": "webhookEndpoint",
  "webhookEndpoint.test": "webhookEndpoint",
  "webhookDelivery.retry": "webhookDelivery",
  productProviderCredential: "productProviderCredential",
  "productProviderCredential.create": "productProviderCredential",
  "productProviderCredential.rotate": "productProviderCredential",
  "productProviderCredential.update": "productProviderCredential",
  "productProviderCredential.delete": "productProviderCredential",
  key: "apiKey",
  updateKey: "apiKey",
  revokeKey: "apiKey",
  resolveTask: "task",
  "credits.grant": "creditOperation",
  updateStaff: "staff",
};

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PUBLISH_TARGET_TYPE: Record<string, string> = {
  version: "planVersion",
  rate: "rate",
  modelPrice: "modelPrice",
  markup: "markup",
  price: "price",
};

export function inferAuditTargetType(
  action: string,
  targetType: string,
  actionTarget?: string,
): string {
  if (action === "delete" && actionTarget) return actionTarget;
  if (action === "publish" && actionTarget)
    return PUBLISH_TARGET_TYPE[actionTarget] ?? actionTarget;
  if (targetType === "BillingAccount") return "account";
  if (targetType && targetType !== "catalog") return targetType;
  return ACTION_TARGET_TYPE[action] ?? targetType;
}

const EXCLUDED_AFTER_KEYS = new Set([
  "action",
  "secret",
  "secretEncrypted",
  "previousSecretEncrypted",
  "apiKey",
  "key",
  "token",
  "password",
  "hash",
]);

export function buildAuditAfterSummary(
  input: Record<string, unknown>,
  resultId: string,
): Record<string, unknown> {
  const summary: Record<string, unknown> = { id: resultId };
  for (const [k, v] of Object.entries(input)) {
    if (EXCLUDED_AFTER_KEYS.has(k) || v === undefined) continue;
    if (
      typeof v === "string" ||
      typeof v === "number" ||
      typeof v === "boolean" ||
      v === null
    ) {
      summary[k] = v;
    } else if (Array.isArray(v)) {
      summary[k] = v.length <= 5 ? v : `[${v.length} items]`;
    }
  }
  return summary;
}

const CATALOG_AUDIT_FIELDS = [
  "id",
  "name",
  "code",
  "key",
  "productId",
  "planId",
  "planVersionId",
  "creditPackId",
  "featureId",
  "modelId",
  "provider",
  "model",
  "variant",
  "version",
  "visibility",
  "status",
  "isActive",
  "publishedAt",
  "deprecatedAt",
  "effectiveFrom",
] as const;

export function buildCatalogAuditSnapshot(row: { id: string }) {
  const source = row as Record<string, unknown>;
  const snapshot: Record<string, string | number | boolean | null> = {};
  for (const key of CATALOG_AUDIT_FIELDS) {
    const value = source[key];
    if (value instanceof Date) snapshot[key] = value.toISOString();
    else if (
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean" ||
      value === null
    )
      snapshot[key] = value;
  }
  return snapshot;
}

export interface RawAuditRow {
  id: string;
  actorIdentityId: string;
  action: string;
  targetType: string;
  targetId: string;
  before: unknown;
  after: unknown;
  createdAt: Date;
}

export async function enrichAuditLogs(db: Database, rows: RawAuditRow[]) {
  if (rows.length === 0) return [];

  const actorIds = new Set<string>();
  const productIds = new Set<string>();
  const planIds = new Set<string>();
  const modelIds = new Set<string>();
  const modelPriceIds = new Set<string>();
  const featureIds = new Set<string>();
  const accountIds = new Set<string>();
  const staffIds = new Set<string>();

  for (const row of rows) {
    if (UUID_RE.test(row.actorIdentityId)) actorIds.add(row.actorIdentityId);
    const resolvedType = inferAuditTargetType(row.action, row.targetType);
    const tid = row.targetId;
    if (resolvedType === "product" && UUID_RE.test(tid)) {
      productIds.add(tid);
    } else if (resolvedType === "plan" && UUID_RE.test(tid)) {
      planIds.add(tid);
    } else if (
      (resolvedType === "aiModel" || resolvedType === "route") &&
      UUID_RE.test(tid)
    ) {
      modelIds.add(tid);
    } else if (
      (resolvedType === "modelPrice" || resolvedType === "routePrice") &&
      UUID_RE.test(tid)
    ) {
      modelPriceIds.add(tid);
    } else if (
      resolvedType === "productAiModel" ||
      resolvedType === "productRoute"
    ) {
      const [pid, mid] = tid.split("_");
      if (pid && UUID_RE.test(pid)) productIds.add(pid);
      if (mid && UUID_RE.test(mid)) modelIds.add(mid);
    } else if (resolvedType === "feature" && UUID_RE.test(tid)) {
      featureIds.add(tid);
    } else if (resolvedType === "staff" && UUID_RE.test(tid)) {
      staffIds.add(tid);
    } else if (resolvedType === "account" && UUID_RE.test(tid)) {
      accountIds.add(tid);
    } else if (
      resolvedType === "CreditOperation" ||
      resolvedType === "creditOperation"
    ) {
      const after = row.after as Record<string, unknown> | null;
      if (typeof after?.accountId === "string" && UUID_RE.test(after.accountId))
        accountIds.add(after.accountId);
      if (typeof after?.productId === "string" && UUID_RE.test(after.productId))
        productIds.add(after.productId);
    }
  }

  for (const sid of staffIds) actorIds.add(sid);

  const [
    identities,
    products,
    plans,
    aiModels,
    modelPrices,
    features,
    accounts,
  ] = await Promise.all([
    actorIds.size > 0
      ? db.identity.findMany({
          where: { id: { in: [...actorIds] } },
          select: {
            id: true,
            displayName: true,
            bindings: { select: { issuer: true, subject: true }, take: 1 },
          },
        })
      : Promise.resolve(
          [] as Array<{
            id: string;
            displayName: string | null;
            bindings: Array<{
              issuer: string | null;
              subject: string | null;
            }>;
          }>,
        ),
    productIds.size > 0
      ? db.product.findMany({
          where: { id: { in: [...productIds] } },
          select: { id: true, name: true, code: true },
        })
      : Promise.resolve(
          [] as Array<{ id: string; name: string; code: string }>,
        ),
    planIds.size > 0
      ? db.plan.findMany({
          where: { id: { in: [...planIds] } },
          select: { id: true, name: true, code: true },
        })
      : Promise.resolve(
          [] as Array<{ id: string; name: string; code: string }>,
        ),
    modelIds.size > 0
      ? db.aiModel.findMany({
          where: { id: { in: [...modelIds] } },
          select: { id: true, provider: true, model: true, variant: true },
        })
      : Promise.resolve(
          [] as Array<{
            id: string;
            provider: string;
            model: string;
            variant: string;
          }>,
        ),
    modelPriceIds.size > 0
      ? db.modelPriceVersion.findMany({
          where: { id: { in: [...modelPriceIds] } },
          select: {
            id: true,
            modelId: true,
            version: true,
            aiModel: { select: { provider: true, model: true } },
          },
        })
      : Promise.resolve(
          [] as Array<{
            id: string;
            modelId: string;
            version: number;
            aiModel: { provider: string; model: string };
          }>,
        ),
    featureIds.size > 0
      ? db.productFeature.findMany({
          where: { id: { in: [...featureIds] } },
          select: { id: true, key: true },
        })
      : Promise.resolve([] as Array<{ id: string; key: string }>),
    accountIds.size > 0
      ? db.billingAccount.findMany({
          where: { id: { in: [...accountIds] } },
          select: { id: true, email: true, externalRef: true },
        })
      : Promise.resolve(
          [] as Array<{
            id: string;
            email: string | null;
            externalRef: string | null;
          }>,
        ),
  ]);

  const identityMap = new Map(identities.map((i) => [i.id, i] as const));
  const productMap = new Map(products.map((p) => [p.id, p] as const));
  const planMap = new Map(plans.map((p) => [p.id, p] as const));
  const modelMap = new Map(aiModels.map((m) => [m.id, m] as const));
  const modelPriceMap = new Map(modelPrices.map((mp) => [mp.id, mp] as const));
  const featureMap = new Map(features.map((f) => [f.id, f] as const));
  const accountMap = new Map(accounts.map((a) => [a.id, a] as const));

  const formatIdentityName = (identityId: string) => {
    const id = identityMap.get(identityId);
    if (!id) return null;
    if (id.displayName) return id.displayName;
    const binding = id.bindings[0];
    return binding?.subject ?? null;
  };

  return rows.map((row) => {
    const resolvedTargetType = inferAuditTargetType(row.action, row.targetType);
    let targetLabel: string | null = null;
    let targetPath: string | null = null;

    if (resolvedTargetType === "product") {
      const p = productMap.get(row.targetId);
      if (p) targetLabel = `${p.name} (${p.code})`;
      targetPath = `/admin/products/${row.targetId}`;
    } else if (resolvedTargetType === "plan") {
      const p = planMap.get(row.targetId);
      if (p) targetLabel = `${p.name} (${p.code})`;
      targetPath = `/admin/plans/${row.targetId}`;
    } else if (
      resolvedTargetType === "aiModel" ||
      resolvedTargetType === "route"
    ) {
      const m = modelMap.get(row.targetId);
      if (m) targetLabel = `${m.provider} / ${m.model}`;
      targetPath = `/admin/models/${row.targetId}`;
    } else if (
      resolvedTargetType === "modelPrice" ||
      resolvedTargetType === "routePrice"
    ) {
      const mp = modelPriceMap.get(row.targetId);
      if (mp) {
        targetLabel = `${mp.aiModel.provider} / ${mp.aiModel.model} (v${mp.version})`;
        targetPath = `/admin/models/${mp.modelId}`;
      }
    } else if (
      resolvedTargetType === "productAiModel" ||
      resolvedTargetType === "productRoute"
    ) {
      const [pid, mid] = row.targetId.split("_");
      const p = pid ? productMap.get(pid) : undefined;
      const m = mid ? modelMap.get(mid) : undefined;
      if (p && m) targetLabel = `${p.code} → ${m.provider}/${m.model}`;
      else if (p) targetLabel = p.name;
      else if (m) targetLabel = `${m.provider}/${m.model}`;
      if (pid) targetPath = `/admin/products/${pid}`;
    } else if (resolvedTargetType === "feature") {
      const f = featureMap.get(row.targetId);
      if (f) targetLabel = f.key;
    } else if (resolvedTargetType === "staff") {
      targetLabel = formatIdentityName(row.targetId);
      targetPath = `/admin/staff/${row.targetId}`;
    } else if (resolvedTargetType === "account") {
      const a = accountMap.get(row.targetId);
      if (a) targetLabel = a.email ?? a.externalRef ?? null;
      targetPath = `/admin/accounts/${row.targetId}`;
    } else if (resolvedTargetType === "task") {
      targetPath = "/admin/tasks";
    } else if (
      resolvedTargetType === "CreditOperation" ||
      resolvedTargetType === "creditOperation"
    ) {
      const after = row.after as Record<string, unknown> | null;
      const aid = typeof after?.accountId === "string" ? after.accountId : null;
      const a = aid ? accountMap.get(aid) : undefined;
      if (a) targetLabel = a.email ?? a.externalRef ?? null;
      if (aid) targetPath = `/admin/accounts/${aid}`;
    }

    if (row.action === "delete") {
      const snapshot = row.before as Record<string, unknown> | null;
      const label =
        snapshot?.name ?? snapshot?.code ?? snapshot?.key ?? snapshot?.model;
      if (!targetLabel && typeof label === "string") targetLabel = label;
      if (snapshot) targetPath = null;
    }

    return {
      ...row,
      actorName: formatIdentityName(row.actorIdentityId),
      resolvedTargetType,
      targetLabel,
      targetPath,
    };
  });
}
