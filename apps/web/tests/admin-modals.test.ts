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
    expect(sectionToActionMap.aiModels).toBe("aiModel");
    expect(sectionToActionMap.modelPrices).toBe("modelPrice");
    expect(sectionToActionMap.productAiModels).toBe("productAiModel");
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
      "visibility",
      "sortOrder",
    ]);
    expect(adminEditFieldDefinitions.feature).toEqual([
      "pricing",
      "requires",
      "defaultModelId",
      "defaultHoldTtlSec",
    ]);
    expect(adminEditFieldDefinitions.aiModel).toEqual([
      "kind",
      "provider",
      "model",
      "displayName",
      "variant",
      "status",
      "contextWindowTokens",
      "maxOutputTokens",
      "canUseImages",
      "canUseAudio",
      "canUseVideo",
      "canUsePdf",
      "canUseTools",
      "supportsReasoning",
      "supportsStructuredOutput",
      "supportsWebSearch",
      "supportsDiarization",
      "capabilities",
    ]);
    expect(adminEditFieldDefinitions.productAiModel).toEqual([
      "isActive",
      "requires",
    ]);
    expect(adminEditFieldDefinitions.markup).toEqual([
      "tiers",
      "minChargeMilli",
      "effectiveFrom",
    ]);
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
      "kind",
      "productScope",
      "visibility",
      "sortOrder",
    ]);
    expect(adminActionDefinitions.aiModel).toEqual([
      "kind",
      "provider",
      "model",
      "displayName",
      "variant",
      "status",
      "contextWindowTokens",
      "maxOutputTokens",
      "canUseImages",
      "canUseAudio",
      "canUseVideo",
      "canUsePdf",
      "canUseTools",
      "supportsReasoning",
      "supportsStructuredOutput",
      "supportsWebSearch",
      "supportsDiarization",
      "capabilities",
    ]);
    expect(adminActionDefinitions.key).toEqual(["productId", "name", "scopes"]);
  });

  test("returns provider-dependent model variants", () => {
    const config = getFieldConfig("aiModel", "variant");
    expect(config.control).toBe("select");
    expect(config.optionLabels?.standard).toBe(
      "admin.enums.aiModelVariant.standard",
    );
    expect(config.getCatalogOptions).toBeDefined();

    const openaiOpts = config.getCatalogOptions!(
      {},
      { provider: "openai", kind: "llm" },
    ).map((o) => o.value);
    expect(openaiOpts).toEqual(["standard", "reasoning", "batch", "flex"]);
    expect(openaiOpts.every((option) => config.optionLabels?.[option])).toBe(
      true,
    );

    const openaiSttOpts = config.getCatalogOptions!(
      {},
      { provider: "openai", kind: "stt" },
    ).map((o) => o.value);
    expect(openaiSttOpts).toEqual(["standard"]);

    const openaiEmbedOpts = config.getCatalogOptions!(
      {},
      { provider: "openai", kind: "embed" },
    ).map((o) => o.value);
    expect(openaiEmbedOpts).toEqual(["standard", "batch"]);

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

  test("uses a non-empty sentinel value for optional defaultModelId select option", () => {
    const config = getFieldConfig("feature", "defaultModelId");
    expect(config.control).toBe("select");
    expect(config.getCatalogOptions).toBeDefined();

    const opts = config.getCatalogOptions!({
      aiModels: [
        {
          id: "model-1",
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

  test("returns type-dependent merge options for entitlementKey", () => {
    const config = getFieldConfig("entitlementKey", "merge");
    expect(config.control).toBe("select");
    expect(config.getCatalogOptions).toBeDefined();

    expect(
      config.getCatalogOptions!({}, { type: "bool" }).map((o) => o.value),
    ).toEqual(["or"]);
    expect(
      config.getCatalogOptions!({}, { type: "int" }).map((o) => o.value),
    ).toEqual(["max"]);
    expect(
      config.getCatalogOptions!({}, { type: "enum" }).map((o) => o.value),
    ).toEqual(["max"]);
  });
});
