import { describe, expect, test } from "vitest";
import {
  ADMIN_NAVIGATION,
  extractProductIdFromPath,
  filterNavGroups,
  findAdminNavItem,
  getProductNavigation,
  isAdminNavActive,
  switchProductPath,
} from "../app/utils/admin-navigation";
import ruLocale from "../i18n/locales/ru.json";
import enLocale from "../i18n/locales/en-US.json";

describe("admin hierarchy navigation", () => {
  test("resolves global and product workspace items for nested routes", () => {
    expect(findAdminNavItem("/admin/products")?.item.labelKey).toBe(
      "admin.nav.products",
    );
    expect(findAdminNavItem("/admin/products/prod-123")?.item.labelKey).toBe(
      "admin.nav.product.summary",
    );
    expect(
      findAdminNavItem("/admin/products/prod-123/analytics")?.item.labelKey,
    ).toBe("admin.nav.product.analytics");
    expect(
      findAdminNavItem("/admin/products/prod-123/features/feat-1")?.item
        .labelKey,
    ).toBe("admin.nav.product.features");
    expect(
      findAdminNavItem("/admin/products/prod-123/accounts/acc-1")?.item
        .labelKey,
    ).toBe("admin.nav.product.accounts");
    expect(
      findAdminNavItem("/admin/products/prod-123/plans")?.item.labelKey,
    ).toBe("admin.nav.product.plans");
    expect(
      findAdminNavItem("/admin/products/prod-123/credit-packs")?.item.labelKey,
    ).toBe("admin.nav.product.creditPacks");
    expect(
      findAdminNavItem("/admin/products/prod-123/entitlements")?.item.labelKey,
    ).toBe("admin.nav.product.entitlements");
    expect(
      findAdminNavItem("/admin/products/prod-123/limits")?.item.labelKey,
    ).toBe("admin.nav.product.limits");
    expect(
      findAdminNavItem("/admin/products/prod-123/integrations")?.item.labelKey,
    ).toBe("admin.nav.product.integrations");
    expect(findAdminNavItem("/admin/plans/plan-456")?.item.labelKey).toBe(
      "admin.nav.plans",
    );
    expect(findAdminNavItem("/admin/models/model-789")?.item.labelKey).toBe(
      "admin.nav.models",
    );
    expect(findAdminNavItem("/admin/accounts/acc-123")?.item.labelKey).toBe(
      "admin.nav.accounts",
    );
    expect(findAdminNavItem("/admin/margins")?.item.labelKey).toBe(
      "admin.nav.margins",
    );
    expect(findAdminNavItem("/admin/audit")?.item.labelKey).toBe(
      "admin.nav.audit",
    );
  });

  test("extracts product id and switches product while keeping subsection", () => {
    expect(extractProductIdFromPath("/admin/products")).toBeNull();
    expect(extractProductIdFromPath("/admin/products/prod-123")).toBe(
      "prod-123",
    );
    expect(extractProductIdFromPath("/admin/products/prod-123/plans")).toBe(
      "prod-123",
    );

    expect(switchProductPath("/admin/products/prod-1", "prod-2")).toBe(
      "/admin/products/prod-2",
    );
    expect(switchProductPath("/admin/products/prod-1/plans", "prod-2")).toBe(
      "/admin/products/prod-2/plans",
    );
    expect(
      switchProductPath("/admin/products/prod-1/features/feat-9", "prod-2"),
    ).toBe("/admin/products/prod-2/features");
    expect(
      switchProductPath("/admin/products/prod-1/accounts/acc-9", "prod-2"),
    ).toBe("/admin/products/prod-2/accounts");
  });

  test("filters global and product navigation by staff permissions", () => {
    const analystPerms = new Set([
      "analytics:read",
      "catalog:read",
      "customers:read",
    ]);
    const analystGlobal = filterNavGroups(ADMIN_NAVIGATION, (p) =>
      analystPerms.has(p),
    );
    const analystGlobalItems = analystGlobal.flatMap((g) =>
      g.items.map((i) => i.to),
    );
    expect(analystGlobalItems).toContain("/admin/margins");
    expect(analystGlobalItems).toContain("/admin/plans");
    expect(analystGlobalItems).not.toContain("/admin/staff");
    expect(analystGlobalItems).not.toContain("/admin/tasks");

    const analystProduct = filterNavGroups(getProductNavigation("p1"), (p) =>
      analystPerms.has(p),
    );
    const analystProductItems = analystProduct.flatMap((g) =>
      g.items.map((i) => i.to),
    );
    expect(analystProductItems).toContain("/admin/products/p1/analytics");
    expect(analystProductItems).not.toContain("/admin/products/p1/settings");
    expect(analystProductItems).not.toContain(
      "/admin/products/p1/integrations",
    );

    const adminPerms = new Set([
      "catalog:read",
      "catalog:write",
      "customers:read",
      "customers:write",
      "integrations:read",
      "integrations:write",
      "audit:read",
      "staff:read",
    ]);
    const adminGlobalItems = filterNavGroups(ADMIN_NAVIGATION, (p) =>
      adminPerms.has(p),
    ).flatMap((g) => g.items.map((i) => i.to));
    expect(adminGlobalItems).not.toContain("/admin/margins");
    expect(adminGlobalItems).toContain("/admin/plans");
    expect(adminGlobalItems).toContain("/admin/tasks");

    const adminProductItems = filterNavGroups(getProductNavigation("p1"), (p) =>
      adminPerms.has(p),
    ).flatMap((g) => g.items.map((i) => i.to));
    expect(adminProductItems).not.toContain("/admin/products/p1/analytics");
    expect(adminProductItems).toContain("/admin/products/p1/settings");
    expect(adminProductItems).toContain("/admin/products/p1/integrations");
  });

  test("marks sidebar links active accurately", () => {
    expect(isAdminNavActive("/admin/products", "/admin/products")).toBe(true);
    expect(
      isAdminNavActive("/admin/products/01931a2b", "/admin/products"),
    ).toBe(false);
    expect(
      isAdminNavActive(
        "/admin/products/01931a2b",
        "/admin/products/01931a2b",
        true,
      ),
    ).toBe(true);
    expect(
      isAdminNavActive(
        "/admin/products/01931a2b/plans",
        "/admin/products/01931a2b",
        true,
      ),
    ).toBe(false);
    expect(isAdminNavActive("/admin/plans/01931a2c", "/admin/plans")).toBe(
      true,
    );
    expect(isAdminNavActive("/admin/models/01931a2d", "/admin/models")).toBe(
      true,
    );
  });

  test("has matching i18n keys for global and product workspace navigation", () => {
    const checkKeys = [
      "filterByProduct",
      "allProducts",
      "nav.backToGlobal",
      "nav.allProducts",
      "nav.groups.analytics",
      "nav.groups.products",
      "nav.groups.catalog",
      "nav.productGroups.overview",
      "nav.productGroups.economy",
      "nav.productGroups.access",
      "nav.productGroups.integration",
      "nav.product.summary",
      "nav.product.analytics",
      "nav.product.features",
      "nav.product.plans",
      "nav.product.models",
      "nav.product.limits",
      "nav.product.accounts",
      "nav.product.integrations",
      "nav.product.settings",
      "plans.bundlesInfo",
      "plans.tabs.subscriptions",
      "plans.tabs.creditPacks",
      "staff.roleNames.analyst",
      "accounts.backToProductAccounts",
      "accounts.openInProduct",
      "accounts.globalProfile",
      "productDetail.readiness.title",
      "productDetail.readiness.ready",
      "productDetail.readiness.incomplete",
      "productDetail.readiness.rate",
      "productDetail.readiness.models",
      "productDetail.readiness.plans",
      "productDetail.readiness.apiKey",
      "productDetail.general",
      "productDetail.backToProducts",
      "productDetail.switchProduct",
      "productDetail.settings",
      "productDetail.lateCommitWindow",
      "productDetail.customSettings",
      "productDetail.notFound",
      "planDetail.backToPlans",
      "planDetail.versions",
      "planDetail.productScope",
      "planDetail.notFound",
      "routeDetail.backToRoutes",
      "routeDetail.prices",
      "routeDetail.products",
      "routeDetail.notFound",
      "nav.accounts",
      "nav.audit",
      "lifecycle.publish",
      "lifecycle.revokeKey",
      "lifecycle.revokeVersion",
      "lifecycle.endVersion",
      "lifecycle.resolveTask",
      "accounts.grantCredits",
      "audit.info",
    ];

    function getNestedValue(
      obj: Record<string, unknown>,
      path: string,
    ): unknown {
      return path
        .split(".")
        .reduce(
          (acc, part) => (acc as Record<string, unknown> | undefined)?.[part],
          obj as unknown,
        );
    }

    for (const key of checkKeys) {
      const ruVal = getNestedValue(ruLocale.admin, key);
      const enVal = getNestedValue(enLocale.admin, key);
      expect(ruVal, `Missing ru translation for admin.${key}`).toBeDefined();
      expect(enVal, `Missing en-US translation for admin.${key}`).toBeDefined();
    }
  });
});
