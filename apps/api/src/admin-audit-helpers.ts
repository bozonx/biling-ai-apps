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
  route: "route",
  updateRoute: "route",
  productRoute: "productRoute",
  updateProductRoute: "productRoute",
  routePrice: "routePrice",
  feature: "feature",
  updateFeature: "feature",
  price: "price",
  updatePrice: "price",
  rate: "rate",
  updateRate: "rate",
  markup: "markup",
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
  key: "apiKey",
  updateKey: "apiKey",
  revokeKey: "apiKey",
  resolveTask: "task",
  "credits.grant": "creditOperation",
  updateStaff: "staff",
};

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function inferAuditTargetType(
  action: string,
  targetType: string,
  deleteTarget?: string,
): string {
  if (action === "delete" && deleteTarget) return deleteTarget;
  if (targetType && targetType !== "catalog") return targetType;
  return ACTION_TARGET_TYPE[action] ?? targetType;
}

const EXCLUDED_AFTER_KEYS = new Set([
  "action",
  "secret",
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
  const routeIds = new Set<string>();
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
    } else if (resolvedType === "route" && UUID_RE.test(tid)) {
      routeIds.add(tid);
    } else if (resolvedType === "productRoute") {
      const [pid, rid] = tid.split("_");
      if (pid && UUID_RE.test(pid)) productIds.add(pid);
      if (rid && UUID_RE.test(rid)) routeIds.add(rid);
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

  const [identities, products, plans, routes, features, accounts] =
    await Promise.all([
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
      routeIds.size > 0
        ? db.modelRoute.findMany({
            where: { id: { in: [...routeIds] } },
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
      featureIds.size > 0
        ? db.productFeature.findMany({
            where: { id: { in: [...featureIds] } },
            select: { id: true, name: true, code: true },
          })
        : Promise.resolve(
            [] as Array<{ id: string; name: string; code: string }>,
          ),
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
  const routeMap = new Map(routes.map((r) => [r.id, r] as const));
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
    } else if (resolvedTargetType === "route") {
      const r = routeMap.get(row.targetId);
      if (r) targetLabel = `${r.provider} / ${r.model}`;
      targetPath = `/admin/routes/${row.targetId}`;
    } else if (resolvedTargetType === "productRoute") {
      const [pid, rid] = row.targetId.split("_");
      const p = pid ? productMap.get(pid) : undefined;
      const r = rid ? routeMap.get(rid) : undefined;
      if (p && r) targetLabel = `${p.code} → ${r.provider}/${r.model}`;
      else if (p) targetLabel = p.name;
      else if (r) targetLabel = `${r.provider}/${r.model}`;
      if (pid) targetPath = `/admin/products/${pid}`;
    } else if (resolvedTargetType === "feature") {
      const f = featureMap.get(row.targetId);
      if (f) targetLabel = `${f.name} (${f.code})`;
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

    return {
      ...row,
      actorName: formatIdentityName(row.actorIdentityId),
      resolvedTargetType,
      targetLabel,
      targetPath,
    };
  });
}
