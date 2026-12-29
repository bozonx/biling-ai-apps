import type { CatalogOffer, CatalogPlan } from "@billing/contracts";
import { defineLocaleKeys, localeKeyFor } from "./locale-keys";

export const PLAN_KIND_KEYS = defineLocaleKeys({
  base: "storefront.planKinds.base",
  addon: "storefront.planKinds.addon",
  bundle: "storefront.planKinds.bundle",
});

export const BILLING_INTERVAL_KEYS = defineLocaleKeys({
  day: "storefront.intervals.day",
  week: "storefront.intervals.week",
  month: "storefront.intervals.month",
  year: "storefront.intervals.year",
});

export const BILLING_INTERVAL_TAB_KEYS = defineLocaleKeys({
  day: "storefront.intervalTabs.day",
  week: "storefront.intervalTabs.week",
  month: "storefront.intervalTabs.month",
  year: "storefront.intervalTabs.year",
});

export const PAYMENT_SOURCE_KEYS = defineLocaleKeys({
  paddle: "storefront.sources.paddle",
  polar: "storefront.sources.polar",
  revenuecat: "storefront.sources.revenuecat",
  manual: "storefront.sources.manual",
});

export function planKindKey(kind: unknown): string {
  return localeKeyFor(PLAN_KIND_KEYS, kind);
}

export function billingIntervalKey(interval: unknown): string {
  return localeKeyFor(BILLING_INTERVAL_KEYS, interval);
}

export function paymentSourceKey(source: unknown): string {
  return localeKeyFor(PAYMENT_SOURCE_KEYS, source);
}

export function planKindLabel(kind: unknown): string {
  const { $i18n } = useNuxtApp();
  return $i18n.t(localeKeyFor(PLAN_KIND_KEYS, kind));
}

export function billingIntervalLabel(interval: unknown): string {
  const { $i18n } = useNuxtApp();
  return $i18n.t(localeKeyFor(BILLING_INTERVAL_KEYS, interval));
}

export function billingIntervalTabLabel(interval: unknown): string {
  const { $i18n } = useNuxtApp();
  return $i18n.t(localeKeyFor(BILLING_INTERVAL_TAB_KEYS, interval));
}

export function paymentSourceLabel(source: unknown): string {
  const { $i18n } = useNuxtApp();
  return $i18n.t(localeKeyFor(PAYMENT_SOURCE_KEYS, source));
}

function normalizeDisplayLocale(locale: string): "ru" | "en-US" {
  return locale === "ru" ? "ru" : "en-US";
}

/** Reads a localized string from a display JSON object. */
export function readLocalizedDisplay(
  display: Record<string, unknown> | undefined,
  key: string,
  locale: string,
): string | null {
  if (!display || typeof display !== "object") return null;
  const raw = display[key];
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const record = raw as Record<string, unknown>;
    const preferred = normalizeDisplayLocale(locale);
    const candidate = record[preferred] ?? record.ru ?? record["en-US"];
    if (typeof candidate === "string") {
      const trimmed = candidate.trim();
      return trimmed.length > 0 ? trimmed : null;
    }
  }
  return null;
}

/** Reads a localized string array (e.g. display.features) from a display JSON object. */
export function readLocalizedList(
  display: Record<string, unknown> | undefined,
  key: string,
  locale: string,
): string[] {
  if (!display || typeof display !== "object") return [];
  const raw = display[key];
  if (Array.isArray(raw)) {
    return raw
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }
  if (raw && typeof raw === "object") {
    const record = raw as Record<string, unknown>;
    const preferred = normalizeDisplayLocale(locale);
    const candidate = record[preferred] ?? record.ru ?? record["en-US"];
    if (Array.isArray(candidate)) {
      return candidate
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim())
        .filter((item) => item.length > 0);
    }
  }
  return [];
}

/** Formats an offer price from integer micro-units and ISO currency code. */
export function formatOfferPrice(
  amountMicros: string,
  currency: string,
  locale: string,
): string {
  const value = BigInt(amountMicros);
  const amount = Number(value) / 1_000_000;
  const code = currency.trim().toUpperCase();
  const hasSubCents = value % 10_000n !== 0n;
  const minDigits = value % 1_000_000n === 0n ? 0 : 2;
  const maxDigits = hasSubCents ? 4 : 2;

  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency: code,
      minimumFractionDigits: minDigits,
      maximumFractionDigits: maxDigits,
    }).format(amount);
  } catch {
    const formatted = new Intl.NumberFormat(locale, {
      minimumFractionDigits: minDigits,
      maximumFractionDigits: maxDigits,
    }).format(amount);
    return `${formatted} ${code}`;
  }
}

function readPositiveMilli(value: unknown): string | null {
  if (typeof value === "string" && /^[1-9][0-9]*$/.test(value.trim())) {
    return value.trim();
  }
  if (typeof value === "number" && Number.isInteger(value) && value > 0) {
    return String(value);
  }
  return null;
}

/** Extracts positive milli-credit grant for a product from plan activeVersion. */
export function getPlanCreditsMilli(
  plan: CatalogPlan,
  productCode: string,
): string | null {
  return readPositiveMilli(plan.activeVersion.creditGrants[productCode]);
}

/** Extracts positive trial milli-credit grant for a product from plan activeVersion. */
export function getPlanTrialCreditsMilli(
  plan: CatalogPlan,
  productCode: string,
): string | null {
  return readPositiveMilli(plan.activeVersion.trialCreditGrants[productCode]);
}

/** Extracts non-false entitlement entries scoped to a product. */
export function getPlanEntitlementsEntries(
  plan: CatalogPlan,
  productCode: string,
): Array<[string, unknown]> {
  const raw = plan.activeVersion.entitlements[productCode];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
  return Object.entries(raw as Record<string, unknown>).filter(
    ([, value]) => value !== false && value !== null && value !== undefined,
  );
}

/** Formats a known entitlement entry into a localized human-readable label. */
export function formatEntitlementEntry(
  key: string,
  value: unknown,
  t: (i18nKey: string, params?: Record<string, unknown>) => string,
): string {
  if (value === true) {
    switch (key) {
      case "ai.enabled":
        return t("storefront.entitlements.aiEnabled");
      case "byok.allowed":
        return t("storefront.entitlements.byokAllowed");
      case "stt.live":
        return t("storefront.entitlements.sttLive");
      default:
        return key;
    }
  }
  if (key === "ai.model_tier" && typeof value === "string") {
    switch (value) {
      case "basic":
        return t("storefront.entitlements.aiModelTier", {
          tier: t("storefront.entitlements.tiers.basic"),
        });
      case "pro":
        return t("storefront.entitlements.aiModelTier", {
          tier: t("storefront.entitlements.tiers.pro"),
        });
      case "enterprise":
        return t("storefront.entitlements.aiModelTier", {
          tier: t("storefront.entitlements.tiers.enterprise"),
        });
    }
  }
  return `${key}: ${String(value)}`;
}

export interface YearlySavings {
  monthlyAmountMicros: string;
  monthlyEquivalentMicros: string;
  savingsPercent: number;
}

/** Computes savings for a yearly offer compared to the matching monthly offer. */
export function computeYearlySavings(
  plan: CatalogPlan,
  yearlyOffer: CatalogOffer,
): YearlySavings | null {
  if (yearlyOffer.interval !== "year" || yearlyOffer.intervalCount !== 1) {
    return null;
  }
  const currency = yearlyOffer.currency.trim().toUpperCase();
  const monthlyOffer = plan.activeVersion.offers.find(
    (offer) =>
      offer.interval === "month" &&
      offer.intervalCount === 1 &&
      offer.currency.trim().toUpperCase() === currency,
  );
  if (!monthlyOffer) return null;

  const monthlyMicros = BigInt(monthlyOffer.amountMicros);
  const yearlyMicros = BigInt(yearlyOffer.amountMicros);
  if (monthlyMicros <= 0n || yearlyMicros <= 0n) return null;

  const fullYearMicros = monthlyMicros * 12n;
  if (yearlyMicros >= fullYearMicros) return null;

  const savingsPercent = Math.round(
    (1 - Number(yearlyMicros) / Number(fullYearMicros)) * 100,
  );
  if (savingsPercent <= 0) return null;

  // Round monthly equivalent to nearest cent (10_000 micros) for clean display.
  const monthlyEquivalentMicros =
    ((yearlyMicros / 12n + 5_000n) / 10_000n) * 10_000n;

  return {
    monthlyAmountMicros: monthlyOffer.amountMicros,
    monthlyEquivalentMicros: monthlyEquivalentMicros.toString(),
    savingsPercent,
  };
}

export interface MaxYearlySavings {
  maxPercent: number;
  varies: boolean;
}

/** Finds the maximum yearly discount percentage across all plans. */
export function getMaxYearlySavings(
  plans: CatalogPlan[],
): MaxYearlySavings | null {
  const percents: number[] = [];
  for (const plan of plans) {
    const yearlyOffer = plan.activeVersion.offers.find(
      (o) => o.interval === "year" && o.intervalCount === 1,
    );
    if (!yearlyOffer) continue;
    const savings = computeYearlySavings(plan, yearlyOffer);
    if (savings) percents.push(savings.savingsPercent);
  }
  if (percents.length === 0) return null;
  const maxPercent = Math.max(...percents);
  const minPercent = Math.min(...percents);
  return { maxPercent, varies: maxPercent !== minPercent };
}
