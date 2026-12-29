import { localeKey } from "./locale-keys";

export interface NavItem {
  /** i18n key of the label. */
  label: string;
  icon: string;
  to: string;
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

export function isNavActive(path: string, to: string): boolean {
  return to === "/" ? path === "/" : path === to || path.startsWith(`${to}/`);
}
