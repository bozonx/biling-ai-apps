import { describe, expect, test } from "vitest";
import {
  parseModelPriceItems,
  getModelPriceSummary,
  buildModelPriceItems,
  getAssignedProductsForModel,
  getActivePriceVersion,
  getPriceVersionStatus,
  formatProductModelRequires,
} from "../app/utils/model-helpers";

describe("model helpers and cost calculations", () => {
  test("builds ModelPriceItems from human-readable USD costs", () => {
    const items = buildModelPriceItems({
      inputUsdPer1M: 1.5,
      outputUsdPer1M: 6.0,
      audioUsdPerMin: 0.006,
    });

    expect(items).toHaveLength(3);

    const inputItem = items.find((i) => i.meter === "input_tokens");
    expect(inputItem).toBeDefined();
    expect(inputItem?.per).toBe("1000000");
    expect(inputItem?.unitNanos).toBe("1500000000"); // 1.5 * 1e9

    const outputItem = items.find((i) => i.meter === "output_tokens");
    expect(outputItem).toBeDefined();
    expect(outputItem?.per).toBe("1000000");
    expect(outputItem?.unitNanos).toBe("6000000000"); // 6.0 * 1e9

    const audioItem = items.find((i) => i.meter === "audio_seconds");
    expect(audioItem).toBeDefined();
    expect(audioItem?.per).toBe("1");
    // 0.006 / 60 * 1e9 = 100000
    expect(audioItem?.unitNanos).toBe("100000");
  });

  test("parses RoutePriceItems into USD rates", () => {
    const items = [
      {
        meter: "input_tokens",
        unitNanos: "1500000000",
        per: "1000000",
      },
      {
        meter: "output_tokens",
        unitNanos: "6000000000",
        per: "1000000",
      },
    ];

    const result = parseModelPriceItems(items);
    expect(result.inputPer1M).toBe(1.5);
    expect(result.outputPer1M).toBe(6.0);
    expect(result.details).toHaveLength(2);
    expect(result.details[0]?.formatted).toBe("$1.50 / 1M");
    expect(result.details[1]?.formatted).toBe("$6.00 / 1M");
  });

  test("resolves model price summary for active published version", () => {
    const modelPrices = [
      {
        id: "mp-1",
        modelId: "model-1",
        version: 1,
        effectiveFrom: "2026-01-01T00:00:00Z",
        publishedAt: "2026-01-01T00:00:00Z",
        items: [
          {
            meter: "input_tokens",
            unitNanos: "2000000000",
            per: "1000000",
          },
          {
            meter: "output_tokens",
            unitNanos: "8000000000",
            per: "1000000",
          },
        ],
      },
      {
        id: "mp-2",
        modelId: "model-1",
        version: 2,
        effectiveFrom: "2026-02-01T00:00:00Z",
        publishedAt: null, // Draft
        items: [],
      },
    ];

    const summary = getModelPriceSummary("model-1", modelPrices);
    expect(summary.version).toBe(1);
    expect(summary.isPublished).toBe(true);
    expect(summary.formattedSummary).toBe("$2.00 / $8.00 (1M)");
  });

  test("handles empty or unconfigured model prices gracefully", () => {
    const summary = getModelPriceSummary("non-existent-model", []);
    expect(summary.version).toBe(0);
    expect(summary.isPublished).toBe(false);
    expect(summary.formattedSummary).toBe("—");
  });

  test("maps assigned products for model", () => {
    const products = [
      { id: "p-1", name: "TyCo", code: "tyco" },
      { id: "p-2", name: "FastCat", code: "fastcat" },
    ];
    const productAiModels = [
      { productId: "p-1", modelId: "model-1", isActive: true },
      { productId: "p-2", modelId: "model-2", isActive: false },
    ];

    const assigned = getAssignedProductsForModel(
      "model-1",
      productAiModels,
      products,
    );
    expect(assigned).toHaveLength(1);
    expect(assigned[0]?.name).toBe("TyCo");
    expect(assigned[0]?.code).toBe("tyco");
    expect(assigned[0]?.isActive).toBe(true);
  });

  test("parses cached_input_tokens and tier labels", () => {
    const result = parseModelPriceItems([
      {
        meter: "cached_input_tokens",
        unitNanos: "75000000",
        per: "1000000",
        tier: { fromContextTokens: 200000 },
        minBillableUnits: "1000",
      },
    ]);

    expect(result.cachedInputPer1M).toBe(0.075);
    expect(result.details[0]?.formatted).toBe("$0.0750 / 1M");
    expect(result.details[0]?.tierLabel).toBe(">200k ctx");
    expect(result.details[0]?.minBillableUnits).toBe("1000");
  });

  test("resolves active price version and statuses respecting effectiveFrom", () => {
    const now = new Date("2026-06-01T00:00:00Z");
    const versions = [
      {
        id: "v1",
        version: 1,
        effectiveFrom: "2026-01-01T00:00:00Z",
        publishedAt: "2026-01-01T00:00:00Z",
      },
      {
        id: "v2",
        version: 2,
        effectiveFrom: "2026-05-01T00:00:00Z",
        publishedAt: "2026-05-01T00:00:00Z",
      },
      {
        id: "v3",
        version: 3,
        effectiveFrom: "2026-07-01T00:00:00Z",
        publishedAt: "2026-05-15T00:00:00Z",
      },
      {
        id: "v4",
        version: 4,
        effectiveFrom: "2026-08-01T00:00:00Z",
        publishedAt: null,
      },
    ];

    const active = getActivePriceVersion(versions, now);
    expect(active?.id).toBe("v2");
    expect(getPriceVersionStatus(versions[0]!, active?.id, now)).toBe(
      "archived",
    );
    expect(getPriceVersionStatus(versions[1]!, active?.id, now)).toBe("active");
    expect(getPriceVersionStatus(versions[2]!, active?.id, now)).toBe(
      "scheduled",
    );
    expect(getPriceVersionStatus(versions[3]!, active?.id, now)).toBe("draft");
  });

  test("formats product model requires JSON", () => {
    expect(formatProductModelRequires({})).toEqual([]);
    expect(
      formatProductModelRequires({
        tier: "pro",
        scopes: ["ai:chat", "ai:pro"],
      }),
    ).toEqual([
      { key: "tier", value: "pro" },
      { key: "scopes", value: "ai:chat, ai:pro" },
    ]);
  });

  test("builds and parses audio_input_tokens for Gemini Live", () => {
    const items = buildModelPriceItems({
      audioInputUsdPer1M: 3.0,
      inputUsdPer1M: 0.3,
      outputUsdPer1M: 2.5,
    });
    const audioInput = items.find((i) => i.meter === "audio_input_tokens");
    expect(audioInput).toBeDefined();
    expect(audioInput?.per).toBe("1000000");
    expect(audioInput?.unitNanos).toBe("3000000000");

    const parsed = parseModelPriceItems(items);
    expect(parsed.audioInputPer1M).toBe(3.0);
    expect(
      parsed.details.find((d) => d.meter === "audio_input_tokens")?.formatted,
    ).toBe("$3.00 / 1M");
  });
});
