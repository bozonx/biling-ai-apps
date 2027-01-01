import {
  adminValues,
  aiModelKinds,
  aiModelStatuses,
  aiModelVariants,
  keyScopes,
  limitMeters,
  publishTargets,
  quotaUnits,
  visibility,
  webhookEvents,
} from "./admin-locale-keys";
import {
  AI_MODEL_KINDS,
  AI_MODEL_STATUSES,
  AI_MODEL_VARIANTS,
  AI_PROVIDER_REGISTRY,
  AI_PROVIDERS,
  getAiModelVariants,
  PRODUCT_API_KEY_SCOPES,
  PRODUCT_WEBHOOK_EVENTS,
} from "@billing/contracts";

export const EMPTY_SELECT_VALUE = "__none__";

export type AdminFieldControl =
  | "text"
  | "number"
  | "select"
  | "segmented"
  | "multiselect"
  | "switch"
  | "datetime"
  | "json";

export interface SelectOption {
  label: string;
  value: string;
}

export interface AdminFieldScope {
  productId?: string;
  productCode?: string;
}

export interface AdminFieldConfig {
  control: AdminFieldControl;
  min?: number;
  max?: number;
  step?: number;
  scale?: number;
  placeholder?: string;
  defaultValue?: string | number | boolean;
  optionLabels?: Record<string, string>;
  options?: string[];
  catalogKey?: string;
  getCatalogOptions?: (
    catalog: Record<string, unknown[]>,
    actionValues?: Record<string, unknown>,
    scope?: AdminFieldScope,
  ) => SelectOption[];
  template?: object | string;
}

export const ADMIN_ENUM_OPTIONS: Record<string, string[]> = {
  status: ["active", "disabled"],
  aiModelStatus: [...AI_MODEL_STATUSES],
  aiModelKind: [...AI_MODEL_KINDS],
  aiModelVariant: [...AI_MODEL_VARIANTS],
  featurePricing: ["fixed", "metered"],
  planKind: ["base", "addon", "bundle"],
  paymentSource: ["manual", "polar", "paddle", "revenuecat"],
  limitWindow: ["minute", "hour", "day", "month"],
  limitMeter: ["requests", "credits", "cost_nanos"],
  quotaUnit: ["count", "bytes", "seconds", "minutes"],
  entitlementType: ["bool", "int", "enum"],
  entitlementMerge: ["max", "or"],
  grantInterval: ["day", "week", "month", "year"],
  publishTarget: ["version", "rate", "modelPrice", "markup", "price"],
  visibility: ["public", "unlisted", "archived"],
  keyScopes: [...PRODUCT_API_KEY_SCOPES],
  webhookEvents: [...PRODUCT_WEBHOOK_EVENTS],
};

export const MODEL_VARIANTS_BY_PROVIDER: Record<string, readonly string[]> =
  Object.fromEntries(
    Object.entries(AI_PROVIDER_REGISTRY).map(([id, spec]) => [
      id,
      spec.variants,
    ]),
  );

export const MODEL_PROVIDERS_BY_KIND: Record<string, string[]> =
  Object.fromEntries(
    AI_MODEL_KINDS.map((kind) => [
      kind,
      Object.values(AI_PROVIDER_REGISTRY)
        .filter((spec) => spec.kinds.includes(kind))
        .map((spec) => spec.id),
    ]),
  );

export const ALL_MODEL_PROVIDERS = AI_PROVIDERS;

export const JSON_TEMPLATES: Record<string, object> = {
  tiers: [
    {
      fromCostNanos: "0",
      multiplierBps: 15000,
    },
  ],
  items: [
    {
      meter: "input_tokens",
      unitNanos: "1000",
      per: "1000",
    },
  ],
  creditGrants: {
    "product-code": "10000",
  },
  limits: {
    "product-code": [
      {
        scope: "account",
        window: "day",
        meter: "requests",
        max: "1000",
      },
    ],
  },
  entitlements: {
    "product-code": {
      standard_access: true,
      max_parallel_requests: 5,
    },
  },
  requires: {},
  capabilities: {},
  overPolicy: {
    mode: "deny",
    graceDays: 0,
  },
};

export function getFieldConfig(
  action: string,
  field: string,
): AdminFieldConfig {
  // 1. JSON fields
  if (
    [
      "creditGrants",
      "entitlements",
      "items",
      "limits",
      "tiers",
      "requires",
      "overPolicy",
      "capabilities",
    ].includes(field)
  ) {
    return {
      control: "json",
      template: JSON_TEMPLATES[field],
    };
  }

  // 2. Datetime fields
  if (["effectiveFrom", "effectiveTo"].includes(field)) {
    return {
      control: "datetime",
    };
  }

  // 3. Number fields
  if (field === "version") {
    return { control: "number", min: 1, step: 1 };
  }
  if (field === "creditGrantIntervalCount") {
    return { control: "number", min: 1, max: 120, step: 1 };
  }
  if (field === "amountMilli") {
    return { control: "number", min: 1, step: 1 };
  }
  if (["minChargeMilli", "max"].includes(field)) {
    return { control: "number", min: 0, step: 1 };
  }
  if (field === "sortOrder") {
    return { control: "number", min: 0, step: 1, defaultValue: 0 };
  }
  if (field === "creditValueMicros") {
    return {
      control: "number",
      min: 0.000001,
      step: 0.000001,
      defaultValue: 0.01,
      scale: 1_000_000,
    };
  }
  if (field === "per") {
    return { control: "number", min: 1, step: 1 };
  }
  if (field === "defaultHoldTtlSec") {
    return { control: "number", min: 1, step: 1, defaultValue: 300 };
  }
  if (field === "validityDays") {
    return { control: "number", min: 1, step: 1, defaultValue: 365 };
  }
  if (field === "contextWindowTokens" || field === "maxOutputTokens") {
    return { control: "number", min: 1, step: 1 };
  }
  if (field === "displayName") {
    return { control: "text", placeholder: "Gemini 2.5 Flash" };
  }
  if (field === "display") {
    return {
      control: "json",
      template: { title: "", description: "" },
    };
  }
  if (action === "price" && field === "unit") {
    return { control: "text", placeholder: "action", defaultValue: "action" };
  }
  if (action === "quotaKey" && field === "unit") {
    return {
      control: "select",
      optionLabels: quotaUnits,
      options: ADMIN_ENUM_OPTIONS.quotaUnit,
      defaultValue: "count",
    };
  }
  if (field === "visibility") {
    return {
      control:
        action === "plan" || action === "creditPack" ? "segmented" : "select",
      optionLabels: visibility,
      options: ADMIN_ENUM_OPTIONS.visibility,
    };
  }
  if (action === "webhookEndpoint" && field === "events") {
    return {
      control: "multiselect",
      optionLabels: webhookEvents,
      options: ADMIN_ENUM_OPTIONS.webhookEvents,
    };
  }
  if (action === "webhookEndpoint" && field === "url") {
    return {
      control: "text",
      placeholder: "https://example.com/webhooks/billing",
    };
  }

  // 4. Catalog selections by ID
  if (field === "productId") {
    return {
      control: "select",
      catalogKey: "products",
      getCatalogOptions: (catalog) => {
        const products = (catalog.products ?? []) as Array<{
          id: string;
          name: string;
          code: string;
        }>;
        return products.map((p) => ({
          label: `${p.name} (${p.code})`,
          value: p.id,
        }));
      },
    };
  }

  if (field === "modelId" || field === "defaultModelId") {
    return {
      control: "select",
      catalogKey: "aiModels",
      getCatalogOptions: (catalog, values, scope) => {
        const models = (catalog.aiModels ?? []) as Array<{
          id: string;
          provider: string;
          model: string;
          variant: string;
          kind: string;
          status?: string;
        }>;
        let filtered = models.filter((m) => m.status !== "disabled");
        if (action === "productAiModel" && field === "modelId") {
          const pid = String(values?.productId ?? scope?.productId ?? "");
          if (pid) {
            const assigned = new Set(
              (
                (catalog.productAiModels ?? []) as Array<{
                  productId: string;
                  modelId: string;
                }>
              )
                .filter((pm) => pm.productId === pid)
                .map((pm) => pm.modelId),
            );
            filtered = filtered.filter((m) => !assigned.has(m.id));
          }
        }
        if (field === "defaultModelId") {
          const pid = String(values?.productId ?? scope?.productId ?? "");
          if (pid) {
            const linked = new Set(
              (
                (catalog.productAiModels ?? []) as Array<{
                  productId: string;
                  modelId: string;
                  isActive?: boolean;
                }>
              )
                .filter((pm) => pm.productId === pid && pm.isActive !== false)
                .map((pm) => pm.modelId),
            );
            filtered = filtered.filter((m) => linked.has(m.id));
          }
        }
        const options = filtered.map((m) => ({
          label: `${m.provider} / ${m.model} [${m.variant}] (${m.kind})`,
          value: m.id,
        }));
        if (field === "defaultModelId") {
          return [{ label: "—", value: EMPTY_SELECT_VALUE }, ...options];
        }
        return options;
      },
    };
  }

  if (field === "planId") {
    return {
      control: "select",
      catalogKey: "plans",
      getCatalogOptions: (catalog, _values, scope) => {
        const plans = (catalog.plans ?? []) as Array<{
          id: string;
          name: string;
          code: string;
          productScope?: string[];
        }>;
        const filtered = scope?.productCode
          ? plans.filter(
              (p) =>
                Array.isArray(p.productScope) &&
                p.productScope.includes(scope.productCode!),
            )
          : plans;
        return filtered.map((p) => ({
          label: `${p.name} (${p.code})`,
          value: p.id,
        }));
      },
    };
  }

  if (field === "featureId") {
    return {
      control: "select",
      catalogKey: "features",
      getCatalogOptions: (catalog, _values, scope) => {
        const features = (catalog.features ?? []) as Array<{
          id: string;
          key: string;
          productId: string;
          pricing?: string;
        }>;
        const products = (catalog.products ?? []) as Array<{
          id: string;
          name: string;
          code: string;
        }>;
        const productById = new Map(products.map((p) => [p.id, p]));
        const filtered = features.filter((f) => {
          if (scope?.productId && f.productId !== scope.productId) return false;
          if (action === "price" && f.pricing && f.pricing !== "fixed") {
            return false;
          }
          return true;
        });
        return filtered.map((f) => {
          const prod = productById.get(f.productId);
          const suffix = prod ? `${prod.name} (${prod.code})` : f.productId;
          return {
            label: scope?.productId ? f.key : `${f.key} — ${suffix}`,
            value: f.id,
          };
        });
      },
    };
  }

  if (field === "creditRateVersionId") {
    return {
      control: "select",
      catalogKey: "rates",
      getCatalogOptions: (catalog) => {
        const rates = (catalog.rates ?? []) as Array<{
          id: string;
          version: number;
          creditValueMicros: string | number;
        }>;
        return rates.map((r) => ({
          label: `v${r.version} — ${r.creditValueMicros} µUSD`,
          value: r.id,
        }));
      },
    };
  }

  // Action-specific IDs (revokeKey, revokeVersion, endVersion, publish)
  if (action === "revokeKey" && field === "id") {
    return {
      control: "select",
      catalogKey: "keys",
      getCatalogOptions: (catalog) => {
        const keys = (catalog.keys ?? []) as Array<{
          id: string;
          name: string;
          prefix: string;
          status: string;
        }>;
        return keys
          .filter((k) => k.status !== "revoked")
          .map((k) => ({
            label: `${k.name} (${k.prefix}...)`,
            value: k.id,
          }));
      },
    };
  }

  if (
    (action === "revokeVersion" || action === "endVersion") &&
    field === "id"
  ) {
    return {
      control: "select",
      catalogKey: "versions",
      getCatalogOptions: (catalog) => {
        const versions = (catalog.versions ?? []) as Array<{
          id: string;
          version: number;
          planId: string;
          revokedAt: string | null;
        }>;
        return versions
          .filter((v) => action === "endVersion" || !v.revokedAt)
          .map((v) => ({
            label: `v${v.version} (Plan ID: ${v.planId})`,
            value: v.id,
          }));
      },
    };
  }

  if (action === "publish" && field === "id") {
    return {
      control: "select",
      getCatalogOptions: (catalog, values) => {
        const target = values?.target as string | undefined;
        if (target === "rate") {
          const rates = (catalog.rates ?? []) as Array<{
            id: string;
            version: number;
            publishedAt: string | null;
          }>;
          return rates
            .filter((r) => !r.publishedAt)
            .map((r) => ({ label: `Rate v${r.version}`, value: r.id }));
        }
        if (target === "modelPrice") {
          const mps = (catalog.modelPrices ?? []) as Array<{
            id: string;
            version: number;
            publishedAt: string | null;
          }>;
          return mps
            .filter((m) => !m.publishedAt)
            .map((m) => ({ label: `ModelPrice v${m.version}`, value: m.id }));
        }
        if (target === "markup") {
          const markups = (catalog.markups ?? []) as Array<{
            id: string;
            version: number;
            publishedAt: string | null;
          }>;
          return markups
            .filter((m) => !m.publishedAt)
            .map((m) => ({ label: `Markup v${m.version}`, value: m.id }));
        }
        if (target === "price") {
          const prices = (catalog.prices ?? []) as Array<{
            id: string;
            version: number;
            publishedAt: string | null;
          }>;
          return prices
            .filter((p) => !p.publishedAt)
            .map((p) => ({ label: `FeaturePrice v${p.version}`, value: p.id }));
        }
        const versions = (catalog.versions ?? []) as Array<{
          id: string;
          version: number;
          publishedAt: string | null;
        }>;
        return versions
          .filter((v) => !v.publishedAt)
          .map((v) => ({ label: `Plan Version v${v.version}`, value: v.id }));
      },
    };
  }

  if (action === "aiModel" && field === "status") {
    return {
      control: "segmented",
      optionLabels: aiModelStatuses,
      options: ADMIN_ENUM_OPTIONS.aiModelStatus,
      defaultValue: "active",
    };
  }

  if (field === "status") {
    return {
      control: "select",
      optionLabels: adminValues,
      options: ADMIN_ENUM_OPTIONS.status,
    };
  }

  if (
    [
      "isActive",
      "keepOnReadOnly",
      "canUseImages",
      "canUseAudio",
      "canUseVideo",
      "canUsePdf",
      "canUseTools",
      "supportsReasoning",
      "supportsStructuredOutput",
      "supportsWebSearch",
      "supportsDiarization",
    ].includes(field)
  ) {
    return {
      control: "switch",
      defaultValue: field === "isActive",
    };
  }

  if (action === "entitlementKey" && field === "type") {
    return {
      control: "select",
      optionLabels: adminValues,
      options: ADMIN_ENUM_OPTIONS.entitlementType,
    };
  }

  if (action === "entitlementKey" && field === "merge") {
    return {
      control: "select",
      optionLabels: adminValues,
      getCatalogOptions: (_catalog, values) => {
        const options = values?.type === "bool" ? ["or"] : ["max"];
        return options.map((v) => ({ value: v, label: v }));
      },
    };
  }

  if (action === "entitlementKey" && field === "enumValues") {
    return {
      control: "text",
      placeholder: "free, pro, enterprise",
    };
  }

  // 5. Enums and Selects for aiModel
  if (action === "aiModel" && field === "kind") {
    return {
      control: "select",
      optionLabels: aiModelKinds,
      options: ADMIN_ENUM_OPTIONS.aiModelKind,
    };
  }

  if (action === "aiModel" && field === "variant") {
    return {
      control: "select",
      optionLabels: aiModelVariants,
      getCatalogOptions: (_catalog, values) => {
        const provider = String(values?.provider || "");
        const kind = String(values?.kind || "");
        const variants = provider
          ? getAiModelVariants(provider, kind)
          : ["standard"];
        return variants.map((v) => ({
          label: v,
          value: v,
        }));
      },
    };
  }

  if (action === "aiModel" && field === "provider") {
    return {
      control: "select",
      getCatalogOptions: (_catalog, values) => {
        const kind = String(values?.kind || "");
        const providers =
          (kind && MODEL_PROVIDERS_BY_KIND[kind]) || ALL_MODEL_PROVIDERS;
        return providers.map((p) => ({
          label: p,
          value: p,
        }));
      },
    };
  }

  if (action === "feature" && field === "pricing") {
    return {
      control: "select",
      optionLabels: adminValues,
      options: ADMIN_ENUM_OPTIONS.featurePricing,
    };
  }

  if (action === "plan" && field === "kind") {
    return {
      control: "segmented",
      optionLabels: adminValues,
      options: ADMIN_ENUM_OPTIONS.planKind,
      getCatalogOptions: (_catalog, _values, scope) => {
        const base = ADMIN_ENUM_OPTIONS.planKind ?? [];
        const opts = scope?.productCode
          ? base.filter((k) => k !== "bundle")
          : base;
        return opts.map((k) => ({ label: k, value: k }));
      },
    };
  }

  if (action === "limitPolicy" && field === "window") {
    return {
      control: "select",
      optionLabels: adminValues,
      options: ADMIN_ENUM_OPTIONS.limitWindow,
    };
  }

  if (action === "limitPolicy" && field === "meter") {
    return {
      control: "select",
      optionLabels: limitMeters,
      options: ADMIN_ENUM_OPTIONS.limitMeter,
    };
  }

  if (action === "version" && field === "creditGrantInterval") {
    return {
      control: "select",
      optionLabels: adminValues,
      options: ADMIN_ENUM_OPTIONS.grantInterval,
    };
  }

  if (action === "publish" && field === "target") {
    return {
      control: "select",
      optionLabels: publishTargets,
      options: ADMIN_ENUM_OPTIONS.publishTarget,
    };
  }

  // 6. Multiselect / Checkboxes
  if (action === "key" && field === "scopes") {
    return {
      control: "multiselect",
      optionLabels: keyScopes,
      options: ADMIN_ENUM_OPTIONS.keyScopes,
    };
  }

  if (action === "plan" && field === "productScope") {
    return {
      control: "multiselect",
      catalogKey: "products",
      getCatalogOptions: (catalog) => {
        const products = (catalog.products ?? []) as Array<{
          id: string;
          name: string;
          code: string;
        }>;
        return products.map((p) => ({
          label: `${p.name} (${p.code})`,
          value: p.code,
        }));
      },
    };
  }

  // 7. Text fields by default
  return { control: "text" };
}
