export interface ModelPriceItem {
  meter: string;
  unitNanos: string | number | bigint;
  per: string | number | bigint;
  tier?: Record<string, unknown> | null;
  minBillableUnits?: string | number | bigint | null;
  billingIncrement?: string | number | bigint | null;
}

export interface ModelPriceSummary {
  version: number;
  isPublished: boolean;
  effectiveFrom: string;
  inputCostPerMillionUsd?: number;
  outputCostPerMillionUsd?: number;
  audioCostPerMinuteUsd?: number;
  charactersCostPerMillionUsd?: number;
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
  const attributes =
    tier.type === "attributes" &&
    tier.attributes &&
    typeof tier.attributes === "object"
      ? tier.attributes
      : undefined;
  const values =
    attributes ??
    (tier.type === "context_tokens" ? { fromContextTokens: tier.from } : tier);
  const entries = Object.entries(values).filter(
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
  audioMinBillableSeconds?: number;
  charactersPer1M?: number;
  details: ModelPriceDetail[];
} {
  let inputPer1M: number | undefined;
  let cachedInputPer1M: number | undefined;
  let cacheWritePer1M: number | undefined;
  let audioInputPer1M: number | undefined;
  let outputPer1M: number | undefined;
  let reasoningPer1M: number | undefined;
  let audioPerMin: number | undefined;
  let audioMinBillableSeconds: number | undefined;
  let charactersPer1M: number | undefined;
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
      if (
        audioMinBillableSeconds === undefined &&
        minBillableUnits !== undefined
      ) {
        audioMinBillableSeconds = Number(minBillableUnits);
      }
      details.push({
        meter: "audio_seconds",
        formatted: `$${rate.toFixed(rate >= 1 ? 2 : 4)} / min`,
        tierLabel,
        minBillableUnits,
        unitNanos: unitNanosStr,
        per: perStr,
      });
    } else if (item.meter === "characters") {
      const rate = +(usdPerUnit * 1_000_000).toFixed(4);
      if (charactersPer1M === undefined) charactersPer1M = rate;
      details.push({
        meter: "characters",
        formatted: `$${rate.toFixed(rate >= 1 ? 2 : 4)} / 1M chars`,
        tierLabel,
        minBillableUnits,
        unitNanos: unitNanosStr,
        per: perStr,
      });
    } else if (item.meter === "tokens") {
      const rate = +(usdPerUnit * 1_000_000).toFixed(4);
      details.push({
        meter: "tokens",
        formatted: `$${rate.toFixed(rate >= 1 ? 2 : 4)} / 1M`,
        tierLabel,
        minBillableUnits,
        unitNanos: unitNanosStr,
        per: perStr,
      });
    } else if (item.meter === "requests") {
      const rate = +usdPerUnit.toFixed(6);
      details.push({
        meter: "requests",
        formatted: `$${rate.toFixed(rate >= 0.01 ? 3 : 4)} / req`,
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
    audioMinBillableSeconds,
    charactersPer1M,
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
  const { inputPer1M, outputPer1M, audioPerMin, charactersPer1M, details } =
    parseModelPriceItems(items);

  let formattedSummary = "";
  if (inputPer1M !== undefined && outputPer1M !== undefined) {
    formattedSummary = `$${inputPer1M.toFixed(inputPer1M >= 1 ? 2 : 3)} / $${outputPer1M.toFixed(outputPer1M >= 1 ? 2 : 3)} (1M)`;
  } else if (audioPerMin !== undefined) {
    formattedSummary = `$${audioPerMin.toFixed(audioPerMin >= 1 ? 2 : 3)} / min`;
  } else if (charactersPer1M !== undefined) {
    formattedSummary = `$${charactersPer1M.toFixed(charactersPer1M >= 1 ? 2 : 3)} / 1M chars`;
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
    charactersCostPerMillionUsd: charactersPer1M,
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
  audioMinBillableSeconds?: number;
  charactersUsdPer1M?: number;
  customMeter?: string;
  customUsdPerUnit?: number;
  customPer?: number;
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
    const minSeconds =
      typeof input.audioMinBillableSeconds === "number" &&
      Number.isFinite(input.audioMinBillableSeconds) &&
      Math.floor(input.audioMinBillableSeconds) > 0
        ? String(Math.floor(input.audioMinBillableSeconds))
        : undefined;
    items.push({
      meter: "audio_seconds",
      unitNanos: String(nanosPerSec),
      per: "1",
      ...(minSeconds ? { minBillableUnits: minSeconds } : {}),
    });
  }

  if (
    typeof input.charactersUsdPer1M === "number" &&
    !Number.isNaN(input.charactersUsdPer1M) &&
    input.charactersUsdPer1M >= 0
  ) {
    const nanos = Math.round(input.charactersUsdPer1M * 1e9);
    items.push({
      meter: "characters",
      unitNanos: String(nanos),
      per: "1000000",
    });
  }

  if (
    input.customMeter &&
    typeof input.customUsdPerUnit === "number" &&
    !Number.isNaN(input.customUsdPerUnit) &&
    input.customUsdPerUnit >= 0
  ) {
    const nanos = Math.round(input.customUsdPerUnit * 1e9);
    const per =
      typeof input.customPer === "number" &&
      Number.isFinite(input.customPer) &&
      input.customPer > 0
        ? Math.floor(input.customPer)
        : 1;
    items.push({
      meter: input.customMeter,
      unitNanos: String(nanos),
      per: String(per),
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

export const DEFAULT_NEW_MODEL_WINDOW_DAYS = 14;

function formatCompactUsd(value: number): string {
  return value >= 1 ? value.toFixed(2) : value.toFixed(4);
}

/**
 * Formats ModelPriceItem array into a compact single-line summary matching Pricing Sync
 */
export function formatModelPriceSummaryLine(items: ModelPriceItem[]): string {
  if (items.length === 0) return "—";
  const parsed = parseModelPriceItems(items);
  const parts: string[] = [];
  const handledMeters = new Set<string>();
  if (parsed.inputPer1M !== undefined) {
    parts.push(`in $${formatCompactUsd(parsed.inputPer1M)}`);
    handledMeters.add("input_tokens");
  }
  if (parsed.outputPer1M !== undefined) {
    parts.push(`out $${formatCompactUsd(parsed.outputPer1M)}`);
    handledMeters.add("output_tokens");
  }
  if (parsed.cachedInputPer1M !== undefined) {
    parts.push(`cache $${formatCompactUsd(parsed.cachedInputPer1M)}`);
    handledMeters.add("cached_input_tokens");
  }
  if (parsed.cacheWritePer1M !== undefined) {
    parts.push(`cache-w $${formatCompactUsd(parsed.cacheWritePer1M)}`);
    handledMeters.add("cache_write_tokens");
  }
  if (parsed.audioInputPer1M !== undefined) {
    parts.push(`audio-in $${formatCompactUsd(parsed.audioInputPer1M)}`);
    handledMeters.add("audio_input_tokens");
  }
  if (parsed.reasoningPer1M !== undefined) {
    parts.push(`reasoning $${formatCompactUsd(parsed.reasoningPer1M)}`);
    handledMeters.add("reasoning_tokens");
  }
  if (parsed.audioPerMin !== undefined) {
    parts.push(
      parsed.audioMinBillableSeconds
        ? `$${formatCompactUsd(parsed.audioPerMin)}/min (min ${parsed.audioMinBillableSeconds}s)`
        : `$${formatCompactUsd(parsed.audioPerMin)}/min`,
    );
    handledMeters.add("audio_seconds");
  }
  if (parsed.charactersPer1M !== undefined) {
    parts.push(`$${formatCompactUsd(parsed.charactersPer1M)}/1M chars`);
    handledMeters.add("characters");
  }
  for (const detail of parsed.details) {
    if (handledMeters.has(detail.meter)) continue;
    parts.push(`${detail.meter}: ${detail.formatted}`);
  }
  return parts.length > 0 ? parts.join(" · ") : "—";
}

/**
 * Returns true if the catalog model was created within the recent window
 */
export function isRecentCatalogModel(
  createdAt: unknown,
  nowMs: number = Date.now(),
  windowDays: number = DEFAULT_NEW_MODEL_WINDOW_DAYS,
): boolean {
  if (!createdAt) return false;
  const ts = new Date(String(createdAt)).getTime();
  if (Number.isNaN(ts)) return false;
  return nowMs - ts <= windowDays * 24 * 60 * 60 * 1000;
}

/**
 * Collects provider names relevant to a product from active credentials and assigned models
 */
export function computeProductRelevantProviders(
  credentials: Array<Record<string, unknown>>,
  productModels: Array<Record<string, unknown>>,
  modelsById: Map<string, Record<string, unknown>>,
): Set<string> {
  const providers = new Set<string>();
  for (const cred of credentials) {
    if (cred.status === "active" && cred.provider) {
      const p = String(cred.provider).trim();
      if (p) providers.add(p);
    }
  }
  for (const pm of productModels) {
    const mid = pm.modelId ? String(pm.modelId) : "";
    if (!mid) continue;
    const model = modelsById.get(mid);
    if (model?.provider) {
      const p = String(model.provider).trim();
      if (p) providers.add(p);
    }
  }
  return providers;
}

export interface UnassignedCatalogModelItem {
  id: string;
  provider: string;
  model: string;
  variant: string;
  kind: string;
  status: string;
  displayName: string | null;
  createdAt: string | null;
  createdAtMs: number;
  hasPublishedPrice: boolean;
  priceSummary: string;
  isNew: boolean;
  isProductProvider: boolean;
}

/**
 * Builds the sorted list of catalog AI models that can be assigned to a product
 */
export function buildUnassignedCatalogModels(params: {
  aiModels: Array<Record<string, unknown>>;
  productModels: Array<Record<string, unknown>>;
  modelPrices: Array<Record<string, unknown>>;
  relevantProviders: Set<string>;
  nowMs?: number;
}): UnassignedCatalogModelItem[] {
  const nowMs = params.nowMs ?? Date.now();
  const nowDate = new Date(nowMs);

  const assignedIds = new Set(
    params.productModels.map((pm) => String(pm.modelId ?? "")),
  );

  const pricesByModelId = new Map<string, RawModelPriceVersion[]>();
  for (const pv of params.modelPrices) {
    const mid = pv.modelId ? String(pv.modelId) : "";
    if (!mid) continue;
    const list = pricesByModelId.get(mid) ?? [];
    list.push(pv as RawModelPriceVersion);
    pricesByModelId.set(mid, list);
  }

  const items: UnassignedCatalogModelItem[] = [];
  for (const m of params.aiModels) {
    const id = m.id ? String(m.id) : "";
    if (!id || assignedIds.has(id)) continue;
    const status = String(m.status ?? "active");
    if (status === "disabled") continue;

    const provider = String(m.provider ?? "");
    const model = String(m.model ?? "");
    const variant = String(m.variant ?? "standard");
    const kind = String(m.kind ?? "llm");
    const displayName = m.displayName ? String(m.displayName) : null;
    const createdAt = m.createdAt ? String(m.createdAt) : null;
    const parsedCreatedAt = createdAt ? new Date(createdAt).getTime() : NaN;
    const createdAtMs = Number.isNaN(parsedCreatedAt) ? 0 : parsedCreatedAt;

    const versions = pricesByModelId.get(id) ?? [];
    const publishedVersions = versions.filter((pv) => Boolean(pv.publishedAt));
    const hasPublishedPrice = publishedVersions.length > 0;
    let priceVersion = getActivePriceVersion(versions, nowDate);
    if (!priceVersion && publishedVersions.length > 0) {
      priceVersion =
        [...publishedVersions].sort((a, b) => {
          const timeB = b.effectiveFrom
            ? new Date(b.effectiveFrom).getTime()
            : 0;
          const timeA = a.effectiveFrom
            ? new Date(a.effectiveFrom).getTime()
            : 0;
          if (timeB !== timeA) return timeB - timeA;
          return Number(b.version || 0) - Number(a.version || 0);
        })[0] ?? null;
    }

    const priceSummary = priceVersion
      ? formatModelPriceSummaryLine(
          (priceVersion.items ?? []) as ModelPriceItem[],
        )
      : "—";

    items.push({
      id,
      provider,
      model,
      variant,
      kind,
      status,
      displayName,
      createdAt,
      createdAtMs,
      hasPublishedPrice,
      priceSummary,
      isNew: isRecentCatalogModel(createdAt, nowMs),
      isProductProvider: params.relevantProviders.has(provider),
    });
  }

  items.sort((a, b) => {
    if (b.createdAtMs !== a.createdAtMs) return b.createdAtMs - a.createdAtMs;
    const providerCmp = a.provider.localeCompare(b.provider);
    if (providerCmp !== 0) return providerCmp;
    const modelCmp = a.model.localeCompare(b.model);
    if (modelCmp !== 0) return modelCmp;
    return a.variant.localeCompare(b.variant);
  });

  return items;
}
