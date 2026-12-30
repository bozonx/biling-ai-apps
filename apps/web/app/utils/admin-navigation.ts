import { localeKey } from "./locale-keys";

export interface AdminNavItem {
  labelKey: string;
  to: string;
  icon: string;
  sectionKey?: string;
  exact?: boolean;
  permission?: string;
}

export interface AdminNavGroup {
  labelKey: string;
  icon: string;
  items: AdminNavItem[];
}

export interface ProductNavItem {
  labelKey: string;
  segment: string;
  icon: string;
  exact?: boolean;
  permission?: string;
}

export interface ProductNavGroup {
  labelKey: string;
  icon: string;
  items: ProductNavItem[];
}

export const ADMIN_NAVIGATION: AdminNavGroup[] = [
  {
    labelKey: localeKey("admin.nav.groups.analytics"),
    icon: "i-lucide-bar-chart-3",
    items: [
      {
        labelKey: localeKey("admin.nav.overview"),
        to: "/admin",
        icon: "i-lucide-layout-dashboard",
        exact: true,
      },
      {
        labelKey: localeKey("admin.nav.margins"),
        to: "/admin/margins",
        icon: "i-lucide-trending-up",
        sectionKey: "margin",
        permission: "analytics:read",
      },
    ],
  },
  {
    labelKey: localeKey("admin.nav.groups.catalog"),
    icon: "i-lucide-folder",
    items: [
      {
        labelKey: localeKey("admin.nav.plans"),
        to: "/admin/bundles",
        icon: "i-lucide-boxes",
        permission: "catalog:read",
      },
      {
        labelKey: localeKey("admin.nav.models"),
        to: "/admin/models",
        icon: "i-lucide-cpu",
        sectionKey: "aiModels",
        permission: "catalog:read",
      },
    ],
  },
  {
    labelKey: localeKey("admin.nav.groups.customers"),
    icon: "i-lucide-users",
    items: [
      {
        labelKey: localeKey("admin.nav.accounts"),
        to: "/admin/accounts",
        icon: "i-lucide-user",
        permission: "customers:read",
      },
    ],
  },
  {
    labelKey: localeKey("admin.nav.groups.operations"),
    icon: "i-lucide-wrench",
    items: [
      {
        labelKey: localeKey("admin.nav.tasks"),
        to: "/admin/tasks",
        icon: "i-lucide-check-square",
        sectionKey: "tasks",
        permission: "customers:write",
      },
      {
        labelKey: localeKey("admin.nav.staff"),
        to: "/admin/staff",
        icon: "i-lucide-shield-check",
        permission: "staff:read",
      },
      {
        labelKey: localeKey("admin.nav.audit"),
        to: "/admin/audit",
        icon: "i-lucide-scroll-text",
        permission: "audit:read",
      },
    ],
  },
];

export const ADMIN_PRODUCT_NAVIGATION: ProductNavGroup[] = [
  {
    labelKey: localeKey("admin.nav.productGroups.overview"),
    icon: "i-lucide-layout-dashboard",
    items: [
      {
        labelKey: localeKey("admin.nav.product.summary"),
        segment: "",
        icon: "i-lucide-layout-dashboard",
        exact: true,
        permission: "catalog:read",
      },
      {
        labelKey: localeKey("admin.nav.product.analytics"),
        segment: "analytics",
        icon: "i-lucide-trending-up",
        permission: "analytics:read",
      },
    ],
  },
  {
    labelKey: localeKey("admin.nav.productGroups.economy"),
    icon: "i-lucide-coins",
    items: [
      {
        labelKey: localeKey("admin.nav.product.features"),
        segment: "features",
        icon: "i-lucide-tags",
        permission: "catalog:read",
      },
      {
        labelKey: localeKey("admin.nav.product.plans"),
        segment: "plans",
        icon: "i-lucide-layers",
        permission: "catalog:read",
      },
      {
        labelKey: localeKey("admin.nav.product.creditPacks"),
        segment: "credit-packs",
        icon: "i-lucide-package",
        permission: "catalog:read",
      },
      {
        labelKey: localeKey("admin.nav.product.models"),
        segment: "models",
        icon: "i-lucide-cpu",
        permission: "catalog:read",
      },
    ],
  },
  {
    labelKey: localeKey("admin.nav.productGroups.access"),
    icon: "i-lucide-shield",
    items: [
      {
        labelKey: localeKey("admin.nav.product.entitlements"),
        segment: "entitlements",
        icon: "i-lucide-key-round",
        permission: "catalog:read",
      },
      {
        labelKey: localeKey("admin.nav.product.limits"),
        segment: "limits",
        icon: "i-lucide-gauge",
        permission: "catalog:read",
      },
      {
        labelKey: localeKey("admin.nav.product.accounts"),
        segment: "accounts",
        icon: "i-lucide-users",
        permission: "customers:read",
      },
    ],
  },
  {
    labelKey: localeKey("admin.nav.productGroups.integration"),
    icon: "i-lucide-plug",
    items: [
      {
        labelKey: localeKey("admin.nav.product.integrations"),
        segment: "integrations",
        icon: "i-lucide-key-round",
        permission: "integrations:read",
      },
      {
        labelKey: localeKey("admin.nav.product.settings"),
        segment: "settings",
        icon: "i-lucide-settings",
        permission: "catalog:write",
      },
    ],
  },
];

export function filterNavGroups(
  groups: AdminNavGroup[],
  can: (permission: string) => boolean,
): AdminNavGroup[] {
  return groups
    .map((group) => ({
      ...group,
      items: group.items.filter(
        (item) => !item.permission || can(item.permission),
      ),
    }))
    .filter((group) => group.items.length > 0);
}

export function extractProductIdFromPath(path: string): string | null {
  const match = path.match(/^\/admin\/products\/([^/]+)/);
  return match?.[1] ? decodeURIComponent(match[1]) : null;
}

export function getAdminPlanPath(
  plan:
    { id?: string; kind?: string; productScope?: string[] } | null | undefined,
  products?: Array<{ id?: string; code?: string }>,
  currentProductId?: string | null,
): string | null {
  if (!plan?.id) return null;
  const planId = encodeURIComponent(String(plan.id));
  if (plan.kind === "bundle") {
    return `/admin/bundles/${planId}`;
  }
  if (currentProductId) {
    return `/admin/products/${encodeURIComponent(String(currentProductId))}/plans/${planId}`;
  }
  const firstCode = Array.isArray(plan.productScope)
    ? plan.productScope[0]
    : undefined;
  if (firstCode && Array.isArray(products)) {
    const matched = products.find((p) => p.code === firstCode && p.id);
    if (matched?.id) {
      return `/admin/products/${encodeURIComponent(String(matched.id))}/plans/${planId}`;
    }
  }
  return `/admin/bundles/${planId}`;
}

export function productNavPath(productId: string, segment: string): string {
  const base = `/admin/products/${encodeURIComponent(productId)}`;
  return segment ? `${base}/${segment}` : base;
}

export function getProductNavigation(productId: string): AdminNavGroup[] {
  return ADMIN_PRODUCT_NAVIGATION.map((group) => ({
    labelKey: group.labelKey,
    icon: group.icon,
    items: group.items.map((item) => ({
      labelKey: item.labelKey,
      to: productNavPath(productId, item.segment),
      icon: item.icon,
      exact: item.exact,
      permission: item.permission,
    })),
  }));
}

export function switchProductPath(
  currentPath: string,
  newProductId: string,
): string {
  const match = currentPath.match(/^\/admin\/products\/[^/]+(?:\/([^/]+))?/);
  const subSection = match?.[1] ?? "";
  return productNavPath(newProductId, subSection);
}

export function findProductNavItem(
  path: string,
  productId: string,
): {
  group: AdminNavGroup;
  item: AdminNavItem;
} | null {
  const groups = getProductNavigation(productId);
  for (const group of groups) {
    for (const item of group.items) {
      if (isAdminNavActive(path, item.to, item.exact)) {
        return { group, item };
      }
    }
  }
  return null;
}

export function findAdminNavItem(path: string): {
  group: AdminNavGroup;
  item: AdminNavItem;
} | null {
  if (path === "/admin/settings" || path.startsWith("/admin/settings/")) {
    return {
      group: {
        labelKey: localeKey("admin.nav.groups.system"),
        icon: "i-lucide-settings",
        items: [],
      },
      item: {
        labelKey: localeKey("admin.nav.settings"),
        to: "/admin/settings",
        icon: "i-lucide-settings",
      },
    };
  }

  const productId = extractProductIdFromPath(path);
  if (productId) {
    return findProductNavItem(path, productId);
  }

  if (path === "/admin/products" || path === "/admin/products/") {
    return {
      group: {
        labelKey: localeKey("admin.nav.groups.products"),
        icon: "i-lucide-package",
        items: [],
      },
      item: {
        labelKey: localeKey("admin.nav.products"),
        to: "/admin/products",
        icon: "i-lucide-package",
      },
    };
  }

  for (const group of ADMIN_NAVIGATION) {
    for (const item of group.items) {
      if (isAdminNavActive(path, item.to, item.exact)) {
        return { group, item };
      }
    }
  }
  return null;
}

export function isAdminNavActive(
  currentPath: string,
  targetPath: string,
  exact = false,
): boolean {
  const normalizedCurrent =
    currentPath.length > 1 && currentPath.endsWith("/")
      ? currentPath.slice(0, -1)
      : currentPath;
  const normalizedTarget =
    targetPath.length > 1 && targetPath.endsWith("/")
      ? targetPath.slice(0, -1)
      : targetPath;

  if (exact || normalizedTarget === "/admin") {
    return normalizedCurrent === normalizedTarget;
  }
  if (normalizedTarget === "/admin/products") {
    return normalizedCurrent === "/admin/products";
  }
  return (
    normalizedCurrent === normalizedTarget ||
    normalizedCurrent.startsWith(`${normalizedTarget}/`)
  );
}
