import type { AccountContext } from "@billing/contracts";
import { localeKey } from "./locale-keys";

export interface NavItem {
  /** i18n key of the label. */
  label: string;
  icon: string;
  to: string;
  exact?: boolean;
}

export const MAIN_NAVIGATION: NavItem[] = [
  {
    label: localeKey("nav.dashboard"),
    icon: "i-lucide-layout-dashboard",
    to: "/",
  },
  {
    label: localeKey("nav.storefront"),
    icon: "i-lucide-shopping-bag",
    to: "/storefront",
  },
  {
    label: localeKey("nav.operations"),
    icon: "i-lucide-list",
    to: "/operations",
  },
];

export const FOOTER_NAVIGATION: NavItem[] = [
  {
    label: localeKey("nav.settings"),
    icon: "i-lucide-settings",
    to: "/settings",
  },
];

export function productNavItems(productCode: string): NavItem[] {
  const base = `/p/${encodeURIComponent(productCode)}`;
  return [
    {
      label: localeKey("nav.dashboard"),
      icon: "i-lucide-layout-dashboard",
      to: base,
      exact: true,
    },
    {
      label: localeKey("nav.storefront"),
      icon: "i-lucide-shopping-bag",
      to: `${base}/plans`,
    },
    {
      label: localeKey("nav.operations"),
      icon: "i-lucide-list",
      to: `${base}/operations`,
    },
  ];
}

export function accountNavItems(showProductsLink: boolean): NavItem[] {
  const items: NavItem[] = [];
  if (showProductsLink) {
    items.push({
      label: localeKey("nav.products"),
      icon: "i-lucide-grid-2x2",
      to: "/",
      exact: true,
    });
  }
  items.push(
    {
      label: localeKey("nav.billing"),
      icon: "i-lucide-credit-card",
      to: "/account/billing",
    },
    {
      label: localeKey("nav.settings"),
      icon: "i-lucide-settings",
      to: "/account/settings",
    },
  );
  return items;
}

export function switchUserProductPath(
  currentPath: string,
  nextProductCode: string,
): string {
  const base = `/p/${encodeURIComponent(nextProductCode)}`;
  const match = currentPath.match(/^\/p\/[^/]+(\/(?:plans|operations))\/?$/);
  return match?.[1] ? `${base}${match[1]}` : base;
}

export function defaultProductCode(
  account: AccountContext | null | undefined,
): string | null {
  const products = account?.products ?? [];
  if (products.length === 0) return null;
  const active = products.find((p) => p.productId === account?.productId);
  return active?.productCode ?? products[0]?.productCode ?? null;
}

export function isNavActive(path: string, to: string, exact = false): boolean {
  if (exact || to === "/") return path === to;
  return path === to || path.startsWith(`${to}/`);
}
