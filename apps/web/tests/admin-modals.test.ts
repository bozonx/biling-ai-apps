import { describe, expect, test } from "vitest";
import {
  sectionToActionMap,
  adminEditFieldDefinitions,
  adminActionDefinitions,
} from "../app/utils/admin-definitions";
import {
  EMPTY_SELECT_VALUE,
  getFieldConfig,
} from "../app/utils/admin-field-config";

describe("admin modals and entity mappings", () => {
  test("maps catalog sections to create actions", () => {
    expect(sectionToActionMap.products).toBe("product");
    expect(sectionToActionMap.plans).toBe("plan");
    expect(sectionToActionMap.versions).toBe("version");
    expect(sectionToActionMap.features).toBe("feature");
    expect(sectionToActionMap.prices).toBe("price");
    expect(sectionToActionMap.rates).toBe("rate");
    expect(sectionToActionMap.routes).toBe("route");
    expect(sectionToActionMap.routePrices).toBe("routePrice");
    expect(sectionToActionMap.productRoutes).toBe("productRoute");
    expect(sectionToActionMap.markups).toBe("markup");
    expect(sectionToActionMap.keys).toBe("key");
    expect(sectionToActionMap.limitPolicies).toBe("limitPolicy");
    expect(sectionToActionMap.entitlementKeys).toBe("entitlementKey");
    expect(sectionToActionMap.tasks).toBeUndefined();
    expect(sectionToActionMap.margin).toBeUndefined();
  });

  test("defines editable fields for catalog entities", () => {
    expect(adminEditFieldDefinitions.product).toEqual(["name", "status"]);
    expect(adminEditFieldDefinitions.plan).toEqual([
      "name",
      "kind",
      "productScope",
    ]);
    expect(adminEditFieldDefinitions.feature).toEqual([
      "pricing",
      "requires",
      "defaultRouteId",
      "defaultHoldTtlSec",
      "status",
    ]);
    expect(adminEditFieldDefinitions.route).toEqual([
      "kind",
      "provider",
      "model",
      "variant",
    ]);
    expect(adminEditFieldDefinitions.productRoute).toEqual(["isActive"]);
    expect(adminEditFieldDefinitions.key).toEqual(["name", "scopes"]);
    expect(adminEditFieldDefinitions.limitPolicy).toEqual([
      "window",
      "meter",
      "max",
      "isActive",
    ]);
    expect(adminEditFieldDefinitions.entitlementKey).toEqual([
      "enumValues",
      "keepOnReadOnly",
      "description",
    ]);
  });

  test("action definitions include all required fields for creation", () => {
    expect(adminActionDefinitions.product).toEqual(["code", "name"]);
    expect(adminActionDefinitions.plan).toEqual([
      "code",
      "name",
      "productScope",
      "kind",
    ]);
    expect(adminActionDefinitions.route).toEqual([
      "kind",
      "provider",
      "model",
      "variant",
    ]);
    expect(adminActionDefinitions.key).toEqual(["productId", "name", "scopes"]);
  });

  test("returns provider-dependent route variants", () => {
    const config = getFieldConfig("route", "variant");
    expect(config.control).toBe("select");
    expect(config.enumKey).toBe("routeVariant");
    expect(config.getCatalogOptions).toBeDefined();

    const openaiOpts = config.getCatalogOptions!(
      {},
      { provider: "openai" },
    ).map((o) => o.value);
    expect(openaiOpts).toEqual(["standard", "reasoning", "batch", "flex"]);

    const anthropicOpts = config.getCatalogOptions!(
      {},
      { provider: "anthropic" },
    ).map((o) => o.value);
    expect(anthropicOpts).toEqual(["standard", "reasoning", "batch"]);

    const deepseekOpts = config.getCatalogOptions!(
      {},
      { provider: "deepseek" },
    ).map((o) => o.value);
    expect(deepseekOpts).toEqual(["standard", "reasoning"]);

    const elevenlabsOpts = config.getCatalogOptions!(
      {},
      { provider: "elevenlabs" },
    ).map((o) => o.value);
    expect(elevenlabsOpts).toEqual(["standard"]);
  });

  test("uses a non-empty sentinel value for optional defaultRouteId select option", () => {
    const config = getFieldConfig("feature", "defaultRouteId");
    expect(config.control).toBe("select");
    expect(config.getCatalogOptions).toBeDefined();

    const opts = config.getCatalogOptions!({
      routes: [
        {
          id: "route-1",
          provider: "openai",
          model: "gpt-4o",
          variant: "standard",
          kind: "llm",
        },
      ],
    });
    expect(opts[0]).toEqual({ label: "—", value: EMPTY_SELECT_VALUE });
    expect(opts.every((o) => o.value !== "")).toBe(true);
  });
});
