export interface ModelPriceItem {
  meter: string;
  unitNanos: string | number | bigint;
  per: string | number | bigint;
  tier?: Record<string, unknown> | null;
  minBillableUnits?: string | number | bigint | null;
}

export interface ModelPriceSummary {
  version: number;
  isPublished: boolean;
  effectiveFrom: string;
  inputCostPerMillionUsd?: number;
  outputCostPerMillionUsd?: number;
  audioCostPerMinuteUsd?: number;
  formattedSummary: string;
}

export interface AssignedProduct {
  productId: string;
  name: string;
  code: string;
  isActive: boolean;
  requires?: Record<string, unknown>;
}

export interface ModelPriceDetail {
  meter: string;
  formatted: string;
  tierLabel?: string;
  minBillableUnits?: string;
  unitNanos?: string;
  per?: string;
}

export type ModelPriceStatus = "active" | "scheduled" | "archived" | "draft";

/**
 * Formats a tier JSON object into a compact human-readable label
 */
export function formatPriceTier(
  tier?: Record<string, unknown> | null,
): string | undefined {
  if (!tier || typeof tier !== "object") return undefined;
  const entries = Object.entries(tier).filter(
    ([, v]) => v !== undefined && v !== null && v !== "",
  );
  if (!entries.length) return undefined;

  return entries
    .map(([key, value]) => {
      if (key === "fromContextTokens" && typeof value === "number") {
        const formatted =
          value >= 1_000_000
            ? `${+(value / 1_000_000).toFixed(1)}M`
            : value >= 1_000
              ? `${Math.round(value / 1_000)}k`
              : String(value);
        return `>${formatted} ctx`;
      }
      return `${key}: ${String(value)}`;
    })
    .join(", ");
}

/**
 * Calculates human-readable USD costs from ModelPriceItem array
 */
export function parseModelPriceItems(items: ModelPriceItem[]): {
  inputPer1M?: number;
  cachedInputPer1M?: number;
  cacheWritePer1M?: number;
  audioInputPer1M?: number;
  outputPer1M?: number;
  reasoningPer1M?: number;
  audioPerMin?: number;
  details: ModelPriceDetail[];
} {
  let inputPer1M: number | undefined;
  let cachedInputPer1M: number | undefined;
  let cacheWritePer1M: number | undefined;
  let audioInputPer1M: number | undefined;
  let outputPer1M: number | undefined;
  let reasoningPer1M: number | undefined;
  let audioPerMin: number | undefined;
  const details: ModelPriceDetail[] = [];

  for (const item of items) {
    const nanos = Number(item.unitNanos);
    const per = Number(item.per) || 1;
    if (Number.isNaN(nanos) || nanos < 0) continue;

    // Rate in USD per 1 basic unit:
    const usdPerUnit = nanos / 1e9 / per;
    const tierLabel = formatPriceTier(item.tier);
    const minBillableUnits =
      item.minBillableUnits !== undefined &&
      item.minBillableUnits !== null &&
      Number(item.minBillableUnits) > 0
        ? String(item.minBillableUnits)
        : undefined;
    const unitNanosStr = String(item.unitNanos);
    const perStr = String(item.per ?? 1);

    if (item.meter === "input_tokens") {
      const rate = +(usdPerUnit * 1_000_000).toFixed(4);
      if (inputPer1M === undefined) inputPer1M = rate;
      details.push({
        meter: "input_tokens",
        formatted: `$${rate.toFixed(rate >= 1 ? 2 : 4)} / 1M`,
        tierLabel,
        minBillableUnits,
        unitNanos: unitNanosStr,
        per: perStr,
      });
    } else if (item.meter === "cached_input_tokens") {
      const rate = +(usdPerUnit * 1_000_000).toFixed(4);
      if (cachedInputPer1M === undefined) cachedInputPer1M = rate;
      details.push({
        meter: "cached_input_tokens",
        formatted: `$${rate.toFixed(rate >= 1 ? 2 : 4)} / 1M`,
        tierLabel,
        minBillableUnits,
        unitNanos: unitNanosStr,
        per: perStr,
      });
    } else if (item.meter === "cache_write_tokens") {
      const rate = +(usdPerUnit * 1_000_000).toFixed(4);
      if (cacheWritePer1M === undefined) cacheWritePer1M = rate;
      details.push({
        meter: "cache_write_tokens",
        formatted: `$${rate.toFixed(rate >= 1 ? 2 : 4)} / 1M`,
        tierLabel,
        minBillableUnits,
        unitNanos: unitNanosStr,
        per: perStr,
      });
    } else if (item.meter === "audio_input_tokens") {
      const rate = +(usdPerUnit * 1_000_000).toFixed(4);
      if (audioInputPer1M === undefined) audioInputPer1M = rate;
      details.push({
        meter: "audio_input_tokens",
        formatted: `$${rate.toFixed(rate >= 1 ? 2 : 4)} / 1M`,
        tierLabel,
        minBillableUnits,
        unitNanos: unitNanosStr,
        per: perStr,
      });
    } else if (item.meter === "output_tokens") {
      const rate = +(usdPerUnit * 1_000_000).toFixed(4);
      if (outputPer1M === undefined) outputPer1M = rate;
      details.push({
        meter: "output_tokens",
        formatted: `$${rate.toFixed(rate >= 1 ? 2 : 4)} / 1M`,
        tierLabel,
        minBillableUnits,
        unitNanos: unitNanosStr,
        per: perStr,
      });
    } else if (item.meter === "reasoning_tokens") {
      const rate = +(usdPerUnit * 1_000_000).toFixed(4);
      if (reasoningPer1M === undefined) reasoningPer1M = rate;
      details.push({
        meter: "reasoning_tokens",
        formatted: `$${rate.toFixed(rate >= 1 ? 2 : 4)} / 1M`,
        tierLabel,
        minBillableUnits,
        unitNanos: unitNanosStr,
        per: perStr,
      });
    } else if (item.meter === "audio_seconds") {
      const rate = +(usdPerUnit * 60).toFixed(4);
      if (audioPerMin === undefined) audioPerMin = rate;
      details.push({
        meter: "audio_seconds",
        formatted: `$${rate.toFixed(rate >= 1 ? 2 : 4)} / min`,
        tierLabel,
        minBillableUnits,
        unitNanos: unitNanosStr,
        per: perStr,
      });
    } else {
      const perLabel =
        per >= 1_000_000 ? `${per / 1_000_000}M` : per > 1 ? `${per}` : "";
      const priceUsd = nanos / 1e9;
      details.push({
        meter: item.meter,
        formatted: `$${priceUsd.toFixed(4)}${perLabel ? ` / ${perLabel}` : ""}`,
        tierLabel,
        minBillableUnits,
        unitNanos: unitNanosStr,
        per: perStr,
      });
    }
  }

  return {
    inputPer1M,
    cachedInputPer1M,
    cacheWritePer1M,
    audioInputPer1M,
    outputPer1M,
    reasoningPer1M,
    audioPerMin,
    details,
  };
}

/**
 * Finds the currently active published price version (publishedAt != null and effectiveFrom <= now)
 */
export function getActivePriceVersion<T extends RawModelPriceVersion>(
  versions: T[],
  now: Date = new Date(),
): T | null {
  const nowMs = now.getTime();
  const eligible = versions
    .filter((pv) => {
      if (!pv.publishedAt) return false;
      if (!pv.effectiveFrom) return true;
      return new Date(pv.effectiveFrom).getTime() <= nowMs;
    })
    .sort((a, b) => {
      const timeB = b.effectiveFrom ? new Date(b.effectiveFrom).getTime() : 0;
      const timeA = a.effectiveFrom ? new Date(a.effectiveFrom).getTime() : 0;
      if (timeB !== timeA) return timeB - timeA;
      return Number(b.version || 0) - Number(a.version || 0);
    });

  return eligible[0] ?? null;
}

/**
 * Determines the lifecycle status of a model price version
 */
export function getPriceVersionStatus(
  pv: RawModelPriceVersion,
  activeVersionId?: string | null,
  now: Date = new Date(),
): ModelPriceStatus {
  if (!pv.publishedAt) return "draft";
  if (activeVersionId && pv.id === activeVersionId) return "active";
  if (
    pv.effectiveFrom &&
    new Date(pv.effectiveFrom).getTime() > now.getTime()
  ) {
    return "scheduled";
  }
  return "archived";
}

/**
 * Formats ProductAiModel.requires JSON into readable entries
 */
export function formatProductModelRequires(
  requires?: Record<string, unknown> | null,
): Array<{ key: string; value: string }> {
  if (!requires || typeof requires !== "object") return [];
  return Object.entries(requires)
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([key, value]) => ({
      key,
      value: Array.isArray(value)
        ? value.join(", ")
        : typeof value === "object"
          ? JSON.stringify(value)
          : String(value),
    }));
}

export interface RawModelPriceVersion {
  id?: string;
  modelId?: string;
  version?: number | string;
  effectiveFrom?: string | Date;
  publishedAt?: string | Date | null;
  items?: ModelPriceItem[];
}

/**
 * Finds and formats active (effectiveFrom <= now) or latest price version for a given model
 */
export function getModelPriceSummary(
  modelId: string,
  modelPrices?: Array<Record<string, unknown>>,
  now: Date = new Date(),
): ModelPriceSummary {
  if (!modelPrices || !modelPrices.length) {
    return {
      version: 0,
      isPublished: false,
      effectiveFrom: "",
      formattedSummary: "—",
    };
  }

  const matching = (modelPrices as unknown as RawModelPriceVersion[]).filter(
    (mp) => mp.modelId === modelId,
  );
  if (!matching.length) {
    return {
      version: 0,
      isPublished: false,
      effectiveFrom: "",
      formattedSummary: "—",
    };
  }

  const active = getActivePriceVersion(matching, now);
  const sortedByVersion = [...matching].sort(
    (a, b) => Number(b.version || 0) - Number(a.version || 0),
  );

  const targetVersion = active ?? sortedByVersion[0];
  if (!targetVersion) {
    return {
      version: 0,
      isPublished: false,
      effectiveFrom: "",
      formattedSummary: "—",
    };
  }

  const items = targetVersion.items || [];
  const { inputPer1M, outputPer1M, audioPerMin, details } =
    parseModelPriceItems(items);

  let formattedSummary = "";
  if (inputPer1M !== undefined && outputPer1M !== undefined) {
    formattedSummary = `$${inputPer1M.toFixed(inputPer1M >= 1 ? 2 : 3)} / $${outputPer1M.toFixed(outputPer1M >= 1 ? 2 : 3)} (1M)`;
  } else if (audioPerMin !== undefined) {
    formattedSummary = `$${audioPerMin.toFixed(audioPerMin >= 1 ? 2 : 3)} / min`;
  } else if (details.length > 0) {
    formattedSummary = details.map((d) => d.formatted).join(", ");
  } else {
    formattedSummary = "—";
  }

  return {
    version: Number(targetVersion.version) || 1,
    isPublished: Boolean(targetVersion.publishedAt),
    effectiveFrom: targetVersion.effectiveFrom
      ? String(targetVersion.effectiveFrom)
      : "",
    inputCostPerMillionUsd: inputPer1M,
    outputCostPerMillionUsd: outputPer1M,
    audioCostPerMinuteUsd: audioPerMin,
    formattedSummary,
  };
}

/**
 * Converts user-friendly USD inputs to ModelPriceItem[] for the backend
 */
export function buildModelPriceItems(input: {
  inputUsdPer1M?: number;
  cachedInputUsdPer1M?: number;
  cacheWriteUsdPer1M?: number;
  audioInputUsdPer1M?: number;
  outputUsdPer1M?: number;
  reasoningUsdPer1M?: number;
  audioUsdPerMin?: number;
  customMeter?: string;
  customUsdPerUnit?: number;
}): ModelPriceItem[] {
  const items: ModelPriceItem[] = [];

  if (
    typeof input.inputUsdPer1M === "number" &&
    !Number.isNaN(input.inputUsdPer1M) &&
    input.inputUsdPer1M >= 0
  ) {
    const nanos = Math.round(input.inputUsdPer1M * 1e9);
    items.push({
      meter: "input_tokens",
      unitNanos: String(nanos),
      per: "1000000",
    });
  }

  if (
    typeof input.cachedInputUsdPer1M === "number" &&
    !Number.isNaN(input.cachedInputUsdPer1M) &&
    input.cachedInputUsdPer1M >= 0
  ) {
    const nanos = Math.round(input.cachedInputUsdPer1M * 1e9);
    items.push({
      meter: "cached_input_tokens",
      unitNanos: String(nanos),
      per: "1000000",
    });
  }

  if (
    typeof input.cacheWriteUsdPer1M === "number" &&
    !Number.isNaN(input.cacheWriteUsdPer1M) &&
    input.cacheWriteUsdPer1M >= 0
  ) {
    const nanos = Math.round(input.cacheWriteUsdPer1M * 1e9);
    items.push({
      meter: "cache_write_tokens",
      unitNanos: String(nanos),
      per: "1000000",
    });
  }

  if (
    typeof input.audioInputUsdPer1M === "number" &&
    !Number.isNaN(input.audioInputUsdPer1M) &&
    input.audioInputUsdPer1M >= 0
  ) {
    const nanos = Math.round(input.audioInputUsdPer1M * 1e9);
    items.push({
      meter: "audio_input_tokens",
      unitNanos: String(nanos),
      per: "1000000",
    });
  }

  if (
    typeof input.outputUsdPer1M === "number" &&
    !Number.isNaN(input.outputUsdPer1M) &&
    input.outputUsdPer1M >= 0
  ) {
    const nanos = Math.round(input.outputUsdPer1M * 1e9);
    items.push({
      meter: "output_tokens",
      unitNanos: String(nanos),
      per: "1000000",
    });
  }

  if (
    typeof input.reasoningUsdPer1M === "number" &&
    !Number.isNaN(input.reasoningUsdPer1M) &&
    input.reasoningUsdPer1M >= 0
  ) {
    const nanos = Math.round(input.reasoningUsdPer1M * 1e9);
    items.push({
      meter: "reasoning_tokens",
      unitNanos: String(nanos),
      per: "1000000",
    });
  }

  if (
    typeof input.audioUsdPerMin === "number" &&
    !Number.isNaN(input.audioUsdPerMin) &&
    input.audioUsdPerMin >= 0
  ) {
    const nanosPerSec = Math.round((input.audioUsdPerMin / 60) * 1e9);
    items.push({
      meter: "audio_seconds",
      unitNanos: String(nanosPerSec),
      per: "1",
    });
  }

  if (
    input.customMeter &&
    typeof input.customUsdPerUnit === "number" &&
    !Number.isNaN(input.customUsdPerUnit) &&
    input.customUsdPerUnit >= 0
  ) {
    const nanos = Math.round(input.customUsdPerUnit * 1e9);
    items.push({
      meter: input.customMeter,
      unitNanos: String(nanos),
      per: "1",
    });
  }

  return items;
}

/**
 * Resolves assigned products for an AI model
 */
export function getAssignedProductsForModel(
  modelId: string,
  productAiModels?: Array<Record<string, unknown>>,
  products?: Array<Record<string, unknown>>,
): AssignedProduct[] {
  if (!productAiModels || !productAiModels.length) return [];
  const assigned = productAiModels.filter((pm) => pm.modelId === modelId);

  return assigned.map((pm) => {
    const prod = products?.find((p) => p.id === pm.productId);
    return {
      productId: String(pm.productId),
      name: (prod?.name as string | undefined) || String(pm.productId),
      code: (prod?.code as string | undefined) || "",
      isActive: Boolean(pm.isActive),
      requires: pm.requires as Record<string, unknown> | undefined,
    };
  });
}
