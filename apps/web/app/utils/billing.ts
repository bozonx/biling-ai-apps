import type { AccountProductWallet } from "@billing/contracts";
import { defineLocaleKeys, localeKeyFor } from "./locale-keys";
import { readLocalizedDisplay } from "./storefront";

export const SUBSCRIPTION_STATUS_KEYS = defineLocaleKeys({
  trialing: "billing.subscriptionStatuses.trialing",
  active: "billing.subscriptionStatuses.active",
  past_due: "billing.subscriptionStatuses.past_due",
  read_only: "billing.subscriptionStatuses.read_only",
  expired: "billing.subscriptionStatuses.expired",
});

export const PAYMENT_STATUS_KEYS = defineLocaleKeys({
  pending: "billing.paymentStatuses.pending",
  succeeded: "billing.paymentStatuses.succeeded",
  failed: "billing.paymentStatuses.failed",
  refunded: "billing.paymentStatuses.refunded",
  partially_refunded: "billing.paymentStatuses.partially_refunded",
  chargeback: "billing.paymentStatuses.chargeback",
});

export const PAYMENT_KIND_KEYS = defineLocaleKeys({
  subscription_initial: "billing.paymentKinds.subscription_initial",
  subscription_renewal: "billing.paymentKinds.subscription_renewal",
  subscription_change: "billing.paymentKinds.subscription_change",
  one_time: "billing.paymentKinds.one_time",
});

export function subscriptionStatusKey(status: unknown): string {
  return localeKeyFor(SUBSCRIPTION_STATUS_KEYS, status);
}

export function paymentStatusKey(status: unknown): string {
  return localeKeyFor(PAYMENT_STATUS_KEYS, status);
}

export function paymentKindKey(kind: unknown): string {
  return localeKeyFor(PAYMENT_KIND_KEYS, kind);
}

export function subscriptionStatusLabel(status: unknown): string {
  const { $i18n } = useNuxtApp();
  return $i18n.t(localeKeyFor(SUBSCRIPTION_STATUS_KEYS, status));
}

export function paymentStatusLabel(status: unknown): string {
  const { $i18n } = useNuxtApp();
  return $i18n.t(localeKeyFor(PAYMENT_STATUS_KEYS, status));
}

export function paymentKindLabel(kind: unknown): string {
  const { $i18n } = useNuxtApp();
  return $i18n.t(localeKeyFor(PAYMENT_KIND_KEYS, kind));
}

export function subscriptionStatusColor(
  status: string,
): "success" | "info" | "warning" | "error" | "neutral" {
  switch (status) {
    case "active":
      return "success";
    case "trialing":
      return "info";
    case "past_due":
    case "read_only":
      return "warning";
    case "expired":
      return "neutral";
    default:
      return "neutral";
  }
}

export function paymentStatusColor(
  status: string,
): "success" | "warning" | "error" | "neutral" {
  switch (status) {
    case "succeeded":
      return "success";
    case "pending":
      return "warning";
    case "failed":
    case "chargeback":
      return "error";
    default:
      return "neutral";
  }
}

export function productDisplayName(
  code: string,
  productNames?: Record<string, string>,
): string {
  return productNames?.[code] ?? code;
}

export function productInitial(name: string): string {
  const trimmed = name.trim();
  return trimmed ? trimmed.charAt(0).toUpperCase() : "?";
}

export interface ResolvedProductDisplay {
  title: string;
  shortDescription: string | null;
  docsUrl: string | null;
  iconUrl: string | null;
}

export function resolveProductDisplay(
  product:
    Pick<AccountProductWallet, "productName" | "display"> | null | undefined,
  locale: string,
): ResolvedProductDisplay {
  const display =
    product?.display &&
    typeof product.display === "object" &&
    !Array.isArray(product.display)
      ? product.display
      : undefined;
  const title =
    readLocalizedDisplay(display, "title", locale) ??
    product?.productName ??
    "";
  const shortDescription = readLocalizedDisplay(
    display,
    "shortDescription",
    locale,
  );
  const rawDocsUrl = readLocalizedDisplay(display, "docsUrl", locale);
  const docsUrl =
    rawDocsUrl && /^https?:\/\//i.test(rawDocsUrl) ? rawDocsUrl : null;
  const rawIconUrl =
    typeof display?.iconUrl === "string" ? display.iconUrl.trim() : "";
  const iconUrl =
    rawIconUrl && /^(https?:\/\/|\/)/i.test(rawIconUrl) ? rawIconUrl : null;

  return { title, shortDescription, docsUrl, iconUrl };
}
