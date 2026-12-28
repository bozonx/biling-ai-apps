export interface AdminNavItem {
  labelKey: string;
  to: string;
  icon: string;
  sectionKey?: string;
  exact?: boolean;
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
}

export interface ProductNavGroup {
  labelKey: string;
  icon: string;
  items: ProductNavItem[];
}

export const ADMIN_NAVIGATION: AdminNavGroup[] = [
  {
    labelKey: "admin.nav.groups.analytics",
    icon: "i-lucide-bar-chart-3",
    items: [
      {
        labelKey: "admin.nav.overview",
        to: "/admin",
        icon: "i-lucide-layout-dashboard",
        exact: true,
      },
      {
        labelKey: "admin.nav.margins",
        to: "/admin/margins",
        icon: "i-lucide-trending-up",
        sectionKey: "margin",
      },
    ],
  },
  {
    labelKey: "admin.nav.groups.catalog",
    icon: "i-lucide-folder",
    items: [
      {
        labelKey: "admin.nav.plans",
        to: "/admin/plans",
        icon: "i-lucide-layers",
        sectionKey: "plans",
      },
      {
        labelKey: "admin.nav.models",
        to: "/admin/models",
        icon: "i-lucide-cpu",
        sectionKey: "aiModels",
      },
    ],
  },
  {
    labelKey: "admin.nav.groups.customers",
    icon: "i-lucide-users",
    items: [
      {
        labelKey: "admin.nav.accounts",
        to: "/admin/accounts",
        icon: "i-lucide-user",
      },
    ],
  },
  {
    labelKey: "admin.nav.groups.operations",
    icon: "i-lucide-wrench",
    items: [
      {
        labelKey: "admin.nav.tasks",
        to: "/admin/tasks",
        icon: "i-lucide-check-square",
        sectionKey: "tasks",
      },
      {
        labelKey: "admin.nav.staff",
        to: "/admin/staff",
        icon: "i-lucide-shield-check",
      },
      {
        labelKey: "admin.nav.audit",
        to: "/admin/audit",
        icon: "i-lucide-scroll-text",
      },
    ],
  },
];

export const ADMIN_PRODUCT_NAVIGATION: ProductNavGroup[] = [
  {
    labelKey: "admin.nav.productGroups.overview",
    icon: "i-lucide-layout-dashboard",
    items: [
      {
        labelKey: "admin.nav.product.summary",
        segment: "",
        icon: "i-lucide-layout-dashboard",
        exact: true,
      },
      {
        labelKey: "admin.nav.product.analytics",
        segment: "analytics",
        icon: "i-lucide-trending-up",
      },
    ],
  },
  {
    labelKey: "admin.nav.productGroups.economy",
    icon: "i-lucide-coins",
    items: [
      {
        labelKey: "admin.nav.product.features",
        segment: "features",
        icon: "i-lucide-tags",
      },
      {
        labelKey: "admin.nav.product.plans",
        segment: "plans",
        icon: "i-lucide-layers",
      },
      {
        labelKey: "admin.nav.product.models",
        segment: "models",
        icon: "i-lucide-cpu",
      },
    ],
  },
  {
    labelKey: "admin.nav.productGroups.access",
    icon: "i-lucide-shield",
    items: [
      {
        labelKey: "admin.nav.product.limits",
        segment: "limits",
        icon: "i-lucide-gauge",
      },
      {
        labelKey: "admin.nav.product.accounts",
        segment: "accounts",
        icon: "i-lucide-users",
      },
    ],
  },
  {
    labelKey: "admin.nav.productGroups.integration",
    icon: "i-lucide-plug",
    items: [
      {
        labelKey: "admin.nav.product.integrations",
        segment: "integrations",
        icon: "i-lucide-key-round",
      },
      {
        labelKey: "admin.nav.product.settings",
        segment: "settings",
        icon: "i-lucide-settings",
      },
    ],
  },
];

export function extractProductIdFromPath(path: string): string | null {
  const match = path.match(/^\/admin\/products\/([^/]+)/);
  return match?.[1] ? decodeURIComponent(match[1]) : null;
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
        labelKey: "admin.nav.groups.system",
        icon: "i-lucide-settings",
        items: [],
      },
      item: {
        labelKey: "admin.nav.settings",
        to: "/admin/settings",
        icon: "i-lucide-settings",
      },
    };
  }

  const productId = extractProductIdFromPath(path);
  if (productId) {
    return findProductNavItem(path, productId);
  }

  if (
    path === "/admin/products" ||
    path === "/admin/products/" ||
    path.startsWith("/admin/pricing") ||
    path.startsWith("/admin/keys") ||
    path.startsWith("/admin/economy")
  ) {
    return {
      group: {
        labelKey: "admin.nav.groups.products",
        icon: "i-lucide-package",
        items: [],
      },
      item: {
        labelKey: "admin.nav.products",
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
    return (
      normalizedCurrent === "/admin/products" ||
      normalizedCurrent.startsWith("/admin/pricing") ||
      normalizedCurrent.startsWith("/admin/keys")
    );
  }
  return (
    normalizedCurrent === normalizedTarget ||
    normalizedCurrent.startsWith(`${normalizedTarget}/`)
  );
}
