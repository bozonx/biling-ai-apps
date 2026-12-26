import {
  PRODUCT_API_KEY_SCOPES,
  PRODUCT_WEBHOOK_EVENTS,
} from "@billing/contracts";

export const EMPTY_SELECT_VALUE = "__none__";

export type AdminFieldControl =
  "text" | "number" | "select" | "multiselect" | "datetime" | "json";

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
  defaultValue?: string | number;
  enumKey?: string;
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
  routeKind: ["llm", "stt", "tts", "image", "video", "mt", "embed"],
  routeVariant: ["standard", "reasoning", "batch", "flex"],
  featurePricing: ["fixed", "metered"],
  planKind: ["base", "addon"],
  limitWindow: ["minute", "hour", "day", "month"],
  limitMeter: ["requests", "credits", "cost_nanos"],
  entitlementType: ["bool", "int", "enum"],
  entitlementMerge: ["max", "or"],
  grantInterval: ["day", "week", "month", "year"],
  publishTarget: ["version", "rate", "routePrice", "markup", "price"],
  visibility: ["public", "unlisted", "archived"],
  keyScopes: [...PRODUCT_API_KEY_SCOPES],
  webhookEvents: [...PRODUCT_WEBHOOK_EVENTS],
};

export const ROUTE_VARIANTS_BY_PROVIDER: Record<string, string[]> = {
  openai: ["standard", "reasoning", "batch", "flex"],
  anthropic: ["standard", "reasoning", "batch"],
  google: ["standard", "reasoning", "batch"],
  openrouter: ["standard", "reasoning"],
  deepseek: ["standard", "reasoning"],
  groq: ["standard", "reasoning", "batch"],
  deepgram: ["standard"],
  deepl: ["standard"],
  elevenlabs: ["standard"],
  mistral: ["standard"],
  cohere: ["standard"],
};

export const ROUTE_PROVIDERS_BY_KIND: Record<string, string[]> = {
  llm: ["openai", "anthropic", "google", "openrouter", "deepseek", "groq"],
  stt: ["groq", "deepgram", "openai"],
  tts: ["openai", "elevenlabs", "deepgram"],
  image: ["openai", "google"],
  video: ["google", "openai"],
  mt: ["google", "deepl"],
  embed: ["openai", "google", "cohere"],
};

export const ALL_ROUTE_PROVIDERS = [
  "openai",
  "anthropic",
  "google",
  "openrouter",
  "deepseek",
  "groq",
  "deepgram",
  "deepl",
  "elevenlabs",
  "mistral",
  "cohere",
];

export const JSON_TEMPLATES: Record<string, object> = {
  tiers: [
    {
      upToCostNanoUsd: "1000000000",
      percent: 20,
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
  overPolicy: {
    mode: "deny",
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
  if (["creditsMilli", "amountMilli"].includes(field)) {
    return { control: "number", min: 1, step: 1 };
  }
  if (["minChargeMilli", "max"].includes(field)) {
    return { control: "number", min: 0, step: 1 };
  }
  if (field === "creditValueMicros") {
    return {
      control: "number",
      min: 0.000001,
      step: 0.01,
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
  if (field === "display") {
    return {
      control: "json",
      template: { title: "", description: "" },
    };
  }
  if (action === "price" && field === "unit") {
    return { control: "text", placeholder: "action", defaultValue: "action" };
  }
  if (field === "visibility") {
    return {
      control: "select",
      enumKey: "visibility",
      options: ADMIN_ENUM_OPTIONS.visibility,
    };
  }
  if (action === "webhookEndpoint" && field === "events") {
    return {
      control: "multiselect",
      enumKey: "webhookEvents",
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

  if (field === "routeId" || field === "defaultRouteId") {
    return {
      control: "select",
      catalogKey: "routes",
      getCatalogOptions: (catalog) => {
        const routes = (catalog.routes ?? []) as Array<{
          id: string;
          provider: string;
          model: string;
          variant: string;
          kind: string;
        }>;
        const options = routes.map((r) => ({
          label: `${r.provider} / ${r.model} [${r.variant}] (${r.kind})`,
          value: r.id,
        }));
        if (field === "defaultRouteId") {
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
        if (target === "routePrice") {
          const rps = (catalog.routePrices ?? []) as Array<{
            id: string;
            version: number;
            publishedAt: string | null;
          }>;
          return rps
            .filter((r) => !r.publishedAt)
            .map((r) => ({ label: `RoutePrice v${r.version}`, value: r.id }));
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

  if (field === "status") {
    return {
      control: "select",
      enumKey: "status",
      options: ADMIN_ENUM_OPTIONS.status,
    };
  }

  if (field === "isActive" || field === "keepOnReadOnly") {
    return {
      control: "select",
      enumKey: "boolean",
      options:
        field === "keepOnReadOnly" ? ["false", "true"] : ["true", "false"],
    };
  }

  if (action === "entitlementKey" && field === "type") {
    return {
      control: "select",
      enumKey: "entitlementType",
      options: ADMIN_ENUM_OPTIONS.entitlementType,
    };
  }

  if (action === "entitlementKey" && field === "merge") {
    return {
      control: "select",
      enumKey: "entitlementMerge",
      options: ADMIN_ENUM_OPTIONS.entitlementMerge,
    };
  }

  if (action === "entitlementKey" && field === "enumValues") {
    return {
      control: "text",
      placeholder: "free, pro, enterprise",
    };
  }

  // 5. Enums and Selects for route
  if (action === "route" && field === "kind") {
    return {
      control: "select",
      enumKey: "routeKind",
      options: ADMIN_ENUM_OPTIONS.routeKind,
    };
  }

  if (action === "route" && field === "variant") {
    return {
      control: "select",
      enumKey: "routeVariant",
      getCatalogOptions: (_catalog, values) => {
        const provider = String(values?.provider || "");
        const variants = (provider && ROUTE_VARIANTS_BY_PROVIDER[provider]) || [
          "standard",
        ];
        return variants.map((v) => ({
          label: v,
          value: v,
        }));
      },
    };
  }

  if (action === "route" && field === "provider") {
    return {
      control: "select",
      getCatalogOptions: (_catalog, values) => {
        const kind = String(values?.kind || "");
        const providers =
          (kind && ROUTE_PROVIDERS_BY_KIND[kind]) || ALL_ROUTE_PROVIDERS;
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
      enumKey: "featurePricing",
      options: ADMIN_ENUM_OPTIONS.featurePricing,
    };
  }

  if (action === "plan" && field === "kind") {
    return {
      control: "select",
      enumKey: "planKind",
      options: ADMIN_ENUM_OPTIONS.planKind,
    };
  }

  if (action === "limitPolicy" && field === "window") {
    return {
      control: "select",
      enumKey: "limitWindow",
      options: ADMIN_ENUM_OPTIONS.limitWindow,
    };
  }

  if (action === "limitPolicy" && field === "meter") {
    return {
      control: "select",
      enumKey: "limitMeter",
      options: ADMIN_ENUM_OPTIONS.limitMeter,
    };
  }

  if (action === "version" && field === "creditGrantInterval") {
    return {
      control: "select",
      enumKey: "grantInterval",
      options: ADMIN_ENUM_OPTIONS.grantInterval,
    };
  }

  if (action === "publish" && field === "target") {
    return {
      control: "select",
      enumKey: "publishTarget",
      options: ADMIN_ENUM_OPTIONS.publishTarget,
    };
  }

  // 6. Multiselect / Checkboxes
  if (action === "key" && field === "scopes") {
    return {
      control: "multiselect",
      enumKey: "keyScopes",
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
