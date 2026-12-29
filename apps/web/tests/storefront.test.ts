import { describe, expect, test } from "vitest";
import type { CatalogPlan } from "@billing/contracts";
import {
  formatOfferPrice,
  getPlanCreditsMilli,
  getPlanEntitlementsEntries,
  readLocalizedDisplay,
  readLocalizedList,
} from "../app/utils/storefront";

describe("storefront helpers", () => {
  test("readLocalizedDisplay resolves locale map and plain string", () => {
    expect(
      readLocalizedDisplay(
        { title: { ru: "Старт", "en-US": "Starter" } },
        "title",
        "ru",
      ),
    ).toBe("Старт");
    expect(
      readLocalizedDisplay(
        { title: { ru: "Старт", "en-US": "Starter" } },
        "title",
        "en-US",
      ),
    ).toBe("Starter");
    expect(readLocalizedDisplay({ badge: "Hot" }, "badge", "ru")).toBe("Hot");
    expect(readLocalizedDisplay({ badge: "   " }, "badge", "ru")).toBeNull();
  });

  test("readLocalizedList resolves localized and plain arrays", () => {
    expect(
      readLocalizedList(
        { features: { ru: [" A ", "", "B"], "en-US": ["X", "Y"] } },
        "features",
        "ru",
      ),
    ).toEqual(["A", "B"]);
    expect(
      readLocalizedList({ features: ["One", "Two"] }, "features", "en-US"),
    ).toEqual(["One", "Two"]);
    expect(readLocalizedList({}, "features", "ru")).toEqual([]);
  });

  test("formatOfferPrice formats micro-units with currency symbol", () => {
    const usd = formatOfferPrice("9900000", "USD", "en-US");
    expect(usd).toContain("9.90");
    const whole = formatOfferPrice("20000000", "usd", "en-US");
    expect(whole).toBe("$20");
    const unknown = formatOfferPrice("1500000", "XYZ", "en-US");
    expect(unknown).toContain("1.50");
    expect(unknown).toContain("XYZ");
    const invalid = formatOfferPrice("1500000", "INVALID", "en-US");
    expect(invalid).toBe("1.50 INVALID");
  });

  test("getPlanCreditsMilli and getPlanEntitlementsEntries scope to product", () => {
    const plan: CatalogPlan = {
      id: "019a85e0-1111-7111-8111-111111111113",
      code: "pro",
      name: "Pro",
      kind: "base",
      productScope: ["app_a"],
      sortOrder: 0,
      display: {},
      activeVersion: {
        id: "019a85e0-1111-7111-8111-111111111114",
        version: 1,
        creditGrantInterval: "month",
        creditGrantIntervalCount: 1,
        creditGrants: { app_a: "500000", app_b: "0" },
        trialCreditGrants: {},
        entitlements: {
          app_a: { ai: true, hidden: false, tier: "pro" },
        },
        quotas: {},
        limits: {},
        effectiveFrom: "2026-01-01T00:00:00.000Z",
        offers: [],
      },
    };

    expect(getPlanCreditsMilli(plan, "app_a")).toBe("500000");
    expect(getPlanCreditsMilli(plan, "app_b")).toBeNull();
    expect(getPlanEntitlementsEntries(plan, "app_a")).toEqual([
      ["ai", true],
      ["tier", "pro"],
    ]);
  });
});
