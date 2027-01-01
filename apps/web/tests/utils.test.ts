import { describe, expect, test } from "vitest";
import {
  availableMilli,
  formatCredits,
  formatRawUnits,
  formatUsdFromNanos,
} from "../app/utils/credits";
import { ApiError, errorMessageKey, toApiError } from "../app/utils/api-error";
import {
  defaultProductCode,
  isNavActive,
  productNavItems,
  switchUserProductPath,
} from "../app/utils/navigation";
import {
  paymentKindKey,
  paymentStatusKey,
  productDisplayName,
  productInitial,
  resolveProductDisplay,
  subscriptionStatusKey,
} from "../app/utils/billing";
import {
  ADMIN_NAVIGATION,
  findAdminNavItem,
  isAdminNavActive,
} from "../app/utils/admin-navigation";

describe("credits", () => {
  test("formats milli-credits without float loss", () => {
    expect(formatCredits("1234500", "en-US")).toBe("1,234.5");
    expect(formatCredits("0", "en-US")).toBe("0");
    expect(formatCredits("9223372036854775807", "en-US")).toBe(
      "9,223,372,036,854,775.807",
    );
  });
  test("available never goes below zero", () => {
    expect(availableMilli("1000", "300")).toBe("700");
    expect(availableMilli("100", "300")).toBe("0");
  });
  test("formats nano-USD with adaptive precision", () => {
    expect(formatUsdFromNanos("0", "en-US")).toBe("$0.00");
    expect(formatUsdFromNanos("38100000", "en-US")).toBe("$0.0381");
    expect(formatUsdFromNanos("115500000", "en-US")).toBe("$0.1155");
    expect(formatUsdFromNanos("12000", "en-US")).toBe("$0.000012");
    expect(formatUsdFromNanos("12500000000", "en-US")).toBe("$12.50");
    expect(formatUsdFromNanos("-38100000", "en-US")).toBe("−$0.0381");
    expect(formatUsdFromNanos("38100000", "en-US", { signed: true })).toBe(
      "+$0.0381",
    );
  });
  test("formats raw units with locale grouping", () => {
    expect(formatRawUnits("38100000", "en-US")).toBe("38,100,000");
    expect(formatRawUnits(5715, "en-US")).toBe("5,715");
  });
});

describe("api errors", () => {
  test("keeps backend code and maps it to a known key", () => {
    const error = toApiError({
      response: { status: 400 },
      data: { code: "INVALID_REQUEST" },
    });
    expect(error.code).toBe("INVALID_REQUEST");
    expect(errorMessageKey(error)).toBe("errors.INVALID_REQUEST");
  });
  test("maps status and unknown codes", () => {
    expect(toApiError({ response: { status: 503 } }).code).toBe("SERVER_ERROR");
    expect(toApiError(new TypeError("fetch failed")).code).toBe(
      "NETWORK_ERROR",
    );
    expect(errorMessageKey(new ApiError("SOMETHING_NEW"))).toBe(
      "errors.UNKNOWN",
    );
  });
});

test("navigation matches nested routes but not the root prefix", () => {
  expect(isNavActive("/settings/account", "/settings")).toBe(true);
  expect(isNavActive("/operations", "/")).toBe(false);
  expect(isNavActive("/p/tyco", "/p/tyco", true)).toBe(true);
  expect(isNavActive("/p/tyco/plans", "/p/tyco", true)).toBe(false);
  expect(isNavActive("/p/tyco/plans", "/p/tyco/plans")).toBe(true);
});

describe("product navigation helpers", () => {
  test("builds product-scoped nav items with exact overview", () => {
    const items = productNavItems("tyco");
    expect(items.map((item) => item.to)).toEqual([
      "/p/tyco",
      "/p/tyco/plans",
      "/p/tyco/operations",
    ]);
    expect(items[0]?.exact).toBe(true);
  });

  test("preserves subpage when switching product", () => {
    expect(switchUserProductPath("/p/tyco", "fastcat")).toBe("/p/fastcat");
    expect(switchUserProductPath("/p/tyco/plans", "fastcat")).toBe(
      "/p/fastcat/plans",
    );
    expect(switchUserProductPath("/p/tyco/operations", "fastcat")).toBe(
      "/p/fastcat/operations",
    );
    expect(switchUserProductPath("/account/billing", "fastcat")).toBe(
      "/p/fastcat",
    );
  });

  test("picks default product code from account context", () => {
    expect(defaultProductCode(null)).toBeNull();
    expect(
      defaultProductCode({
        accountId: "11111111-1111-4111-8111-111111111111",
        productId: "22222222-2222-4222-8222-222222222222",
        products: [
          {
            productId: "33333333-3333-4333-8333-333333333333",
            productCode: "fastcat",
            productName: "FastCat",
            balanceMilli: "0",
            heldMilli: "0",
            debtMilli: "0",
          },
          {
            productId: "22222222-2222-4222-8222-222222222222",
            productCode: "tyco",
            productName: "TyCo",
            balanceMilli: "1000",
            heldMilli: "0",
            debtMilli: "0",
          },
        ],
      }),
    ).toBe("tyco");
  });
});

describe("billing helpers", () => {
  test("maps statuses and kinds to locale keys", () => {
    expect(subscriptionStatusKey("active")).toBe(
      "billing.subscriptionStatuses.active",
    );
    expect(subscriptionStatusKey("unknown-status")).toBe("common.unknown");
    expect(paymentStatusKey("succeeded")).toBe(
      "billing.paymentStatuses.succeeded",
    );
    expect(paymentKindKey("one_time")).toBe("billing.paymentKinds.one_time");
  });

  test("formats product display names and initials", () => {
    expect(productDisplayName("tyco", { tyco: "TyCo" })).toBe("TyCo");
    expect(productDisplayName("other", { tyco: "TyCo" })).toBe("other");
    expect(productInitial("tyco")).toBe("T");
    expect(productInitial("  ")).toBe("?");
  });

  test("resolves localized product display with safe URLs and fallback", () => {
    expect(
      resolveProductDisplay(
        {
          productName: "Sandbox",
          display: {
            iconUrl: "https://cdn.example.com/icon.png",
            title: { ru: "Песочница", "en-US": "Demo Sandbox" },
            shortDescription: {
              ru: "Демо описание",
              "en-US": "Demo description",
            },
            docsUrl: {
              ru: "https://docs.example.com/ru",
              "en-US": "https://docs.example.com/en",
            },
          },
        },
        "ru",
      ),
    ).toEqual({
      title: "Песочница",
      shortDescription: "Демо описание",
      docsUrl: "https://docs.example.com/ru",
      iconUrl: "https://cdn.example.com/icon.png",
    });

    expect(
      resolveProductDisplay(
        {
          productName: "Sandbox",
          display: {
            iconUrl: "javascript:alert(1)",
            docsUrl: { "en-US": "javascript:alert(2)" },
          },
        },
        "en-US",
      ),
    ).toEqual({
      title: "Sandbox",
      shortDescription: null,
      docsUrl: null,
      iconUrl: null,
    });
  });
});

describe("admin navigation", () => {
  test("excludes settings from sidebar navigation", () => {
    const allPaths = ADMIN_NAVIGATION.flatMap((group) =>
      group.items.map((item) => item.to),
    );
    expect(allPaths).not.toContain("/admin/settings");
  });

  test("resolves admin nav items including settings", () => {
    expect(findAdminNavItem("/admin")?.item.labelKey).toBe(
      "admin.nav.overview",
    );
    expect(findAdminNavItem("/admin/products")?.item.labelKey).toBe(
      "admin.nav.allProducts",
    );
    expect(findAdminNavItem("/admin/settings")?.item.labelKey).toBe(
      "admin.nav.settings",
    );
  });

  test("evaluates active state correctly", () => {
    expect(isAdminNavActive("/admin", "/admin")).toBe(true);
    expect(isAdminNavActive("/admin/products", "/admin")).toBe(false);
    expect(isAdminNavActive("/admin/products", "/admin/products")).toBe(true);
    expect(isAdminNavActive("/admin/products/item-1", "/admin/products")).toBe(
      false,
    );
    expect(isAdminNavActive("/admin/bundles/item-1", "/admin/bundles")).toBe(
      true,
    );
  });
});
