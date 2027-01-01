import { BadGatewayException, Inject, Injectable } from "@nestjs/common";
import {
  AI_PROVIDERS,
  AI_PROVIDER_REGISTRY,
  aiModelKindSchema,
  legacyModelCapabilities,
  legacyModelCapabilitiesSchema,
  modelPriceTierSchema,
  getAiProviderSpec,
  type AiModelKind,
  type AiModelStatus,
  type PricingSyncApplyRequest,
  type PricingSyncApplyResponse,
  type PricingSyncDeprecationReason,
  type PricingSyncDiffEntry,
  type PricingSyncDiffStatus,
  type PricingSyncPreviewResponse,
  type PricingSyncPriceItem,
  type PricingSyncSource,
} from "@billing/contracts";
import type { Prisma } from "./generated/prisma/client.js";
import { Database } from "./database.js";

export const LITELLM_PRICES_URL =
  "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";
export const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models";

const FETCH_TIMEOUT_MS = 15_000;

export interface ParsedExternalModel {
  provider: string;
  model: string;
  variant: string;
  kind: AiModelKind;
  displayName: string | null;
  contextWindowTokens: number | null;
  maxOutputTokens: number | null;
  canUseImages: boolean;
  canUseAudio: boolean;
  canUseVideo: boolean;
  canUsePdf: boolean;
  canUseTools: boolean;
  supportsReasoning: boolean;
  supportsStructuredOutput: boolean;
  supportsWebSearch: boolean;
  supportsDiarization: boolean;
  deprecationDate: string | null;
  items: PricingSyncPriceItem[];
  unmappedPriceFields?: string[];
}

export interface ExistingPriceVersionForDiff {
  version: number;
  effectiveFrom: Date;
  publishedAt: Date | null;
  items: Array<{
    meter: string;
    unitNanos: bigint;
    per: bigint;
    tier: unknown;
    minBillableUnits: bigint | null;
    billingIncrement?: bigint | null;
  }>;
}

export interface ExistingModelForDiff {
  id: string;
  provider: string;
  model: string;
  variant: string;
  kind: AiModelKind;
  status: AiModelStatus;
  displayName: string | null;
  contextWindowTokens: number | null;
  maxOutputTokens: number | null;
  canUseImages: boolean;
  canUseAudio: boolean;
  canUseVideo: boolean;
  canUsePdf: boolean;
  canUseTools: boolean;
  supportsReasoning: boolean;
  supportsStructuredOutput: boolean;
  supportsWebSearch: boolean;
  supportsDiarization: boolean;
  priceVersions: ExistingPriceVersionForDiff[];
}

const LITELLM_PROVIDER_MAP = new Map(
  Object.values(AI_PROVIDER_REGISTRY).flatMap(({ id, liteLlm }) =>
    (liteLlm?.aliases ?? []).map((alias) => [alias, id] as const),
  ),
);
const MODEL_PREFIXES_TO_STRIP = Object.values(AI_PROVIDER_REGISTRY).flatMap(
  ({ liteLlm }) => (liteLlm?.modelPrefixes ?? []).map((prefix) => prefix + "/"),
);

const LITELLM_MODE_TO_KIND: Record<string, AiModelKind> = {
  chat: "llm",
  completion: "llm",
  responses: "llm",
  embedding: "embed",
  image_generation: "image",
  audio_transcription: "stt",
  audio_speech: "tts",
  video_generation: "video",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toFiniteNonNegativeNumber(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= 0 ? value : null;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  }
  return null;
}

function toPositiveInt(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return Math.floor(value);
  }
  return null;
}

function tokenCostItem(
  meter: string,
  usdPerToken: unknown,
): PricingSyncPriceItem | null {
  const num = toFiniteNonNegativeNumber(usdPerToken);
  if (num === null) return null;
  const nanosPerMillion = Math.round(num * 1e15);
  if (!Number.isFinite(nanosPerMillion) || nanosPerMillion < 0) return null;
  return {
    meter,
    unitNanos: String(nanosPerMillion),
    per: "1000000",
  };
}

function unitCostItem(
  meter: string,
  usdPerUnit: unknown,
): PricingSyncPriceItem | null {
  const num = toFiniteNonNegativeNumber(usdPerUnit);
  if (num === null) return null;
  const nanos = Math.round(num * 1e9);
  if (!Number.isFinite(nanos) || nanos < 0) return null;
  return {
    meter,
    unitNanos: String(nanos),
    per: "1",
  };
}

function normalizeLiteLlmModelId(
  rawKey: string,
  provider: string,
): string | null {
  let id = rawKey.trim();
  if (!id) return null;
  for (const prefix of MODEL_PREFIXES_TO_STRIP) {
    if (id.startsWith(prefix)) {
      id = id.slice(prefix.length);
      break;
    }
  }
  if (!id || id.includes("/") || id.startsWith("ft:")) {
    return null;
  }
  if (provider === "openai" && id.startsWith("gpt-4-turbo-preview")) {
    return id;
  }
  return id;
}

function deduplicateModels(
  models: ParsedExternalModel[],
): ParsedExternalModel[] {
  const byKey = new Map<string, ParsedExternalModel>();
  for (const entry of models) {
    const key = `${entry.provider}:${entry.model}:${entry.variant}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, entry);
      continue;
    }
    const existingDeprecated = Boolean(existing.deprecationDate);
    const entryDeprecated = Boolean(entry.deprecationDate);
    if (existingDeprecated && !entryDeprecated) {
      byKey.set(key, entry);
      continue;
    }
    if (
      existingDeprecated === entryDeprecated &&
      entry.items.length > existing.items.length
    ) {
      byKey.set(key, entry);
    }
  }
  return [...byKey.values()];
}

const LITELLM_TOKEN_RATES = {
  input_cost_per_token: "input_tokens",
  output_cost_per_token: "output_tokens",
  cache_read_input_token_cost: "cached_input_tokens",
  cache_creation_input_token_cost: "cache_write_tokens",
  input_cost_per_audio_token: "audio_input_tokens",
  output_cost_per_reasoning_token: "reasoning_tokens",
} as const;

const LITELLM_UNIT_RATES: Partial<Record<AiModelKind, Record<string, string>>> =
  {
    stt: { input_cost_per_second: "audio_seconds" },
    tts: {
      input_cost_per_second: "audio_seconds",
      input_cost_per_character: "characters",
    },
    mt: { input_cost_per_character: "characters" },
    image: { output_cost_per_image: "images" },
    video: { output_cost_per_second: "video_seconds" },
  };

function parseLiteLlmPrices(
  value: Record<string, unknown>,
  provider: string,
  kind: AiModelKind,
) {
  const items: PricingSyncPriceItem[] = [];
  const unitRates = LITELLM_UNIT_RATES[kind] ?? {};
  for (const [field, meter] of Object.entries(LITELLM_TOKEN_RATES)) {
    const item = tokenCostItem(meter, value[field]);
    if (item) items.push(item);
  }
  for (const [field, meter] of Object.entries(unitRates)) {
    const item = unitCostItem(meter, value[field]);
    if (!item) continue;
    const minimum =
      kind === "stt" && meter === "audio_seconds"
        ? getAiProviderSpec(provider)?.minimumAudioSeconds
        : undefined;
    items.push(minimum ? { ...item, minBillableUnits: minimum } : item);
  }
  const unmappedPriceFields = Object.entries(value)
    .filter(
      ([field, amount]) =>
        /(?:^|_)cost(?:_|$)/.test(field) &&
        typeof amount === "number" &&
        amount > 0 &&
        !Object.hasOwn(LITELLM_TOKEN_RATES, field) &&
        !Object.hasOwn(unitRates, field),
    )
    .map(([field]) => field)
    .sort();
  return { items, unmappedPriceFields };
}

export function parseLiteLlmDump(
  raw: Record<string, unknown>,
): ParsedExternalModel[] {
  const result: ParsedExternalModel[] = [];

  for (const [rawKey, value] of Object.entries(raw)) {
    if (rawKey === "sample_spec" || !isRecord(value)) continue;
    const rawProvider =
      typeof value.litellm_provider === "string"
        ? value.litellm_provider.trim().toLowerCase()
        : "";
    const provider = LITELLM_PROVIDER_MAP.get(rawProvider);
    if (!provider) continue;

    const spec = AI_PROVIDER_REGISTRY[provider];
    if (!spec) continue;

    const rawMode =
      typeof value.mode === "string" ? value.mode.trim().toLowerCase() : "";
    const kind = LITELLM_MODE_TO_KIND[rawMode];
    if (!kind || !spec.kinds.includes(kind)) continue;

    const model = normalizeLiteLlmModelId(rawKey, provider);
    if (!model) continue;

    const { items, unmappedPriceFields } = parseLiteLlmPrices(
      value,
      provider,
      kind,
    );
    if (!items.length && !unmappedPriceFields.length) continue;

    const deprecationDate =
      typeof value.deprecation_date === "string" &&
      value.deprecation_date.trim() !== ""
        ? value.deprecation_date.trim()
        : null;

    result.push({
      provider,
      model,
      variant: "standard",
      kind,
      displayName: null,
      contextWindowTokens:
        toPositiveInt(value.max_input_tokens) ??
        toPositiveInt(value.max_tokens),
      maxOutputTokens: toPositiveInt(value.max_output_tokens),
      canUseImages: Boolean(value.supports_vision),
      canUseAudio: Boolean(value.supports_audio_input),
      canUseVideo: Boolean(value.supports_video_input),
      canUsePdf: Boolean(value.supports_pdf_input),
      canUseTools: Boolean(
        value.supports_function_calling || value.supports_tool_choice,
      ),
      supportsReasoning: Boolean(value.supports_reasoning),
      supportsStructuredOutput: Boolean(value.supports_response_schema),
      supportsWebSearch: Boolean(value.supports_web_search),
      supportsDiarization: Boolean(value.supports_diarization),
      deprecationDate,
      items,
      ...(unmappedPriceFields.length ? { unmappedPriceFields } : {}),
    });
  }

  return deduplicateModels(result);
}

export function parseOpenRouterDump(raw: unknown): ParsedExternalModel[] {
  if (!isRecord(raw) || !Array.isArray(raw.data)) return [];
  const result: ParsedExternalModel[] = [];

  for (const entry of raw.data) {
    if (!isRecord(entry)) continue;
    const id = typeof entry.id === "string" ? entry.id.trim() : "";
    if (!id) continue;

    const pricing = isRecord(entry.pricing) ? entry.pricing : null;
    if (!pricing) continue;

    const items: PricingSyncPriceItem[] = [];
    const pushItem = (item: PricingSyncPriceItem | null) => {
      if (item) items.push(item);
    };

    pushItem(tokenCostItem("input_tokens", pricing.prompt));
    pushItem(tokenCostItem("output_tokens", pricing.completion));
    pushItem(tokenCostItem("cached_input_tokens", pricing.input_cache_read));
    pushItem(tokenCostItem("cache_write_tokens", pricing.input_cache_write));
    pushItem(tokenCostItem("reasoning_tokens", pricing.internal_reasoning));

    if (items.length === 0) continue;

    const architecture = isRecord(entry.architecture)
      ? entry.architecture
      : null;
    const inputModalities = Array.isArray(architecture?.input_modalities)
      ? architecture.input_modalities
      : [];
    const supportedParams = Array.isArray(entry.supported_parameters)
      ? entry.supported_parameters
      : [];
    const topProvider = isRecord(entry.top_provider)
      ? entry.top_provider
      : null;

    result.push({
      provider: "openrouter",
      model: id,
      variant: "standard",
      kind: "llm",
      displayName:
        typeof entry.name === "string" && entry.name.trim() !== ""
          ? entry.name.trim()
          : null,
      contextWindowTokens: toPositiveInt(entry.context_length),
      maxOutputTokens: toPositiveInt(topProvider?.max_completion_tokens),
      canUseImages: inputModalities.includes("image"),
      canUseAudio: inputModalities.includes("audio"),
      canUseVideo: inputModalities.includes("video"),
      canUsePdf: inputModalities.includes("file"),
      canUseTools: supportedParams.includes("tools"),
      supportsReasoning:
        supportedParams.includes("reasoning") ||
        supportedParams.includes("include_reasoning"),
      supportsStructuredOutput:
        supportedParams.includes("structured_outputs") ||
        supportedParams.includes("response_format"),
      supportsWebSearch: supportedParams.includes("web_search_options"),
      supportsDiarization: false,
      deprecationDate: null,
      items,
    });
  }

  return deduplicateModels(result);
}

function getEffectivePriceVersion(
  versions: ExistingPriceVersionForDiff[],
  now: Date,
): ExistingPriceVersionForDiff | null {
  if (versions.length === 0) return null;
  const nowMs = now.getTime();
  const eligible = versions
    .filter((v) => v.publishedAt !== null && v.effectiveFrom.getTime() <= nowMs)
    .sort((a, b) => {
      const diff = b.effectiveFrom.getTime() - a.effectiveFrom.getTime();
      return diff !== 0 ? diff : b.version - a.version;
    });
  if (eligible.length > 0) return eligible[0] ?? null;

  const byVersion = [...versions].sort((a, b) => b.version - a.version);
  return byVersion[0] ?? null;
}

function toSerializedPriceItems(
  version: ExistingPriceVersionForDiff | null,
): PricingSyncPriceItem[] {
  if (!version) return [];
  return version.items.map((item) => ({
    meter: item.meter,
    unitNanos: item.unitNanos.toString(),
    per: item.per.toString(),
    ...(isRecord(item.tier)
      ? { tier: modelPriceTierSchema.parse(item.tier) }
      : {}),
    ...(item.billingIncrement != null
      ? { billingIncrement: String(item.billingIncrement) }
      : {}),
    ...(item.minBillableUnits !== null
      ? { minBillableUnits: item.minBillableUnits.toString() }
      : {}),
  }));
}

function normalizeMinBillable(value: string | null | undefined): bigint {
  if (!value) return 0n;
  const parsed = BigInt(value);
  return parsed > 0n ? parsed : 0n;
}

function normalizePriceMap(
  items: PricingSyncPriceItem[],
): Map<string, { scaled: bigint; minBillableUnits: bigint }> {
  const map = new Map<string, { scaled: bigint; minBillableUnits: bigint }>();
  for (const item of items) {
    if (item.tier) continue;
    const per = BigInt(item.per);
    if (per <= 0n) continue;
    const scaled = (BigInt(item.unitNanos) * 1_000_000n) / per;
    map.set(item.meter, {
      scaled,
      minBillableUnits: normalizeMinBillable(item.minBillableUnits),
    });
  }
  return map;
}

function arePricesEqual(
  currentItems: PricingSyncPriceItem[],
  proposedItems: PricingSyncPriceItem[],
): boolean {
  const current = normalizePriceMap(currentItems);
  const proposed = normalizePriceMap(proposedItems);
  if (current.size !== proposed.size) return false;
  for (const [meter, value] of proposed.entries()) {
    const cur = current.get(meter);
    if (
      !cur ||
      cur.scaled !== value.scaled ||
      cur.minBillableUnits !== value.minBillableUnits
    ) {
      return false;
    }
  }
  return true;
}

function mergeProposedMinBillableUnits(
  currentItems: PricingSyncPriceItem[],
  extItems: PricingSyncPriceItem[],
): PricingSyncPriceItem[] {
  const currentBaseByMeter = new Map<string, PricingSyncPriceItem>();
  for (const item of currentItems) {
    if (!item.tier) {
      currentBaseByMeter.set(item.meter, item);
    }
  }
  return extItems.map((item) => {
    const existing = currentBaseByMeter.get(item.meter);
    return {
      ...item,
      ...(existing?.billingIncrement
        ? { billingIncrement: existing.billingIncrement }
        : {}),
      ...(item.minBillableUnits == null && existing?.minBillableUnits != null
        ? { minBillableUnits: existing.minBillableUnits }
        : {}),
    };
  });
}

function isDeprecationDateInPast(
  deprecationDate: string | null,
  now: Date,
): boolean {
  if (!deprecationDate) return false;
  const parsed = Date.parse(deprecationDate);
  return Number.isFinite(parsed) && parsed <= now.getTime();
}

const STATUS_ORDER: Record<PricingSyncDiffStatus, number> = {
  price_changed: 0,
  deprecated: 1,
  new: 2,
  up_to_date: 3,
};

export function computePricingSyncDiff(
  source: PricingSyncSource,
  externalModels: ParsedExternalModel[],
  existingModels: ExistingModelForDiff[],
  now: Date = new Date(),
): PricingSyncPreviewResponse {
  const coveredProviders =
    source === "openrouter"
      ? ["openrouter"]
      : [...new Set(externalModels.map((m) => m.provider))].sort();
  const coveredSet = new Set(coveredProviders);

  const uncoveredProviders =
    source === "openrouter"
      ? []
      : AI_PROVIDERS.filter(
          (p) => p !== "openrouter" && !coveredSet.has(p),
        ).sort();

  const existingByKey = new Map<string, ExistingModelForDiff>();
  for (const existing of existingModels) {
    existingByKey.set(
      `${existing.provider}:${existing.model}:${existing.variant}`,
      existing,
    );
  }

  const seenExternalKeys = new Set<string>();
  const entries: PricingSyncDiffEntry[] = [];

  for (const ext of externalModels) {
    const key = `${ext.provider}:${ext.model}:${ext.variant}`;
    seenExternalKeys.add(key);

    const existing = existingByKey.get(key) ?? null;
    const isDeprecatedInSource = isDeprecationDateInPast(
      ext.deprecationDate,
      now,
    );

    if (isDeprecatedInSource) {
      if (existing && existing.status === "active") {
        const currentVersion = getEffectivePriceVersion(
          existing.priceVersions,
          now,
        );
        entries.push({
          key,
          status: "deprecated",
          provider: existing.provider,
          model: existing.model,
          variant: existing.variant,
          kind: existing.kind,
          existingModelId: existing.id,
          existingStatus: existing.status,
          displayName: existing.displayName ?? ext.displayName,
          contextWindowTokens:
            existing.contextWindowTokens ?? ext.contextWindowTokens,
          maxOutputTokens: existing.maxOutputTokens ?? ext.maxOutputTokens,
          canUseImages: existing.canUseImages || ext.canUseImages,
          canUseAudio: existing.canUseAudio || ext.canUseAudio,
          canUseVideo: existing.canUseVideo || ext.canUseVideo,
          canUsePdf: existing.canUsePdf || ext.canUsePdf,
          canUseTools: existing.canUseTools || ext.canUseTools,
          supportsReasoning:
            existing.supportsReasoning || ext.supportsReasoning,
          supportsStructuredOutput:
            existing.supportsStructuredOutput || ext.supportsStructuredOutput,
          supportsWebSearch:
            existing.supportsWebSearch || ext.supportsWebSearch,
          supportsDiarization:
            existing.supportsDiarization || ext.supportsDiarization,
          deprecationDate: ext.deprecationDate,
          deprecationReason: "deprecation_date",
          currentItems: toSerializedPriceItems(currentVersion),
          proposedItems: ext.items,
          unmappedPriceFields: ext.unmappedPriceFields,
        });
      }
      continue;
    }

    if (!existing) {
      entries.push({
        key,
        status: "new",
        provider: ext.provider,
        model: ext.model,
        variant: ext.variant,
        kind: ext.kind,
        existingModelId: null,
        existingStatus: null,
        displayName: ext.displayName,
        contextWindowTokens: ext.contextWindowTokens,
        maxOutputTokens: ext.maxOutputTokens,
        canUseImages: ext.canUseImages,
        canUseAudio: ext.canUseAudio,
        canUseVideo: ext.canUseVideo,
        canUsePdf: ext.canUsePdf,
        canUseTools: ext.canUseTools,
        supportsReasoning: ext.supportsReasoning,
        supportsStructuredOutput: ext.supportsStructuredOutput,
        supportsWebSearch: ext.supportsWebSearch,
        supportsDiarization: ext.supportsDiarization,
        deprecationDate: ext.deprecationDate,
        deprecationReason: null,
        currentItems: [],
        proposedItems: ext.items,
        unmappedPriceFields: ext.unmappedPriceFields,
      });
      continue;
    }

    if (existing.status !== "active") {
      continue;
    }

    const currentVersion = getEffectivePriceVersion(
      existing.priceVersions,
      now,
    );
    const currentItems = toSerializedPriceItems(currentVersion);
    const proposedItems = mergeProposedMinBillableUnits(
      currentItems,
      ext.items,
    );
    const status: PricingSyncDiffStatus = arePricesEqual(
      currentItems,
      proposedItems,
    )
      ? "up_to_date"
      : "price_changed";

    entries.push({
      key,
      status,
      provider: existing.provider,
      model: existing.model,
      variant: existing.variant,
      kind: existing.kind,
      existingModelId: existing.id,
      existingStatus: existing.status,
      displayName: existing.displayName ?? ext.displayName,
      contextWindowTokens:
        existing.contextWindowTokens ?? ext.contextWindowTokens,
      maxOutputTokens: existing.maxOutputTokens ?? ext.maxOutputTokens,
      canUseImages: existing.canUseImages,
      canUseAudio: existing.canUseAudio,
      canUseVideo: existing.canUseVideo,
      canUsePdf: existing.canUsePdf,
      canUseTools: existing.canUseTools,
      supportsReasoning: existing.supportsReasoning,
      supportsStructuredOutput: existing.supportsStructuredOutput,
      supportsWebSearch: existing.supportsWebSearch,
      supportsDiarization: existing.supportsDiarization,
      deprecationDate: ext.deprecationDate,
      deprecationReason: null,
      currentItems,
      proposedItems,
      unmappedPriceFields: ext.unmappedPriceFields,
    });
  }

  for (const existing of existingModels) {
    if (
      existing.status !== "active" ||
      existing.variant !== "standard" ||
      !coveredSet.has(existing.provider)
    ) {
      continue;
    }
    const key = `${existing.provider}:${existing.model}:${existing.variant}`;
    if (seenExternalKeys.has(key)) continue;

    if (existing.status !== "active") {
      continue;
    }

    const currentVersion = getEffectivePriceVersion(
      existing.priceVersions,
      now,
    );
    const deprecationReason: PricingSyncDeprecationReason =
      "missing_from_source";

    entries.push({
      key,
      status: "deprecated",
      provider: existing.provider,
      model: existing.model,
      variant: existing.variant,
      kind: existing.kind,
      existingModelId: existing.id,
      existingStatus: existing.status,
      displayName: existing.displayName,
      contextWindowTokens: existing.contextWindowTokens,
      maxOutputTokens: existing.maxOutputTokens,
      canUseImages: existing.canUseImages,
      canUseAudio: existing.canUseAudio,
      canUseVideo: existing.canUseVideo,
      canUsePdf: existing.canUsePdf,
      canUseTools: existing.canUseTools,
      supportsReasoning: existing.supportsReasoning,
      supportsStructuredOutput: existing.supportsStructuredOutput,
      supportsWebSearch: existing.supportsWebSearch,
      supportsDiarization: existing.supportsDiarization,
      deprecationDate: null,
      deprecationReason,
      currentItems: toSerializedPriceItems(currentVersion),
      proposedItems: [],
    });
  }

  entries.sort((a, b) => {
    const statusDiff = STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
    if (statusDiff !== 0) return statusDiff;
    const providerDiff = a.provider.localeCompare(b.provider);
    if (providerDiff !== 0) return providerDiff;
    return a.model.localeCompare(b.model);
  });

  const counts = {
    new: 0,
    priceChanged: 0,
    upToDate: 0,
    deprecated: 0,
  };
  for (const entry of entries) {
    if (entry.status === "new") counts.new += 1;
    else if (entry.status === "price_changed") counts.priceChanged += 1;
    else if (entry.status === "up_to_date") counts.upToDate += 1;
    else if (entry.status === "deprecated") counts.deprecated += 1;
  }

  return {
    source,
    fetchedAt: now.toISOString(),
    coveredProviders,
    uncoveredProviders,
    counts,
    entries,
  };
}

function toPrismaPriceItemCreate(item: PricingSyncPriceItem) {
  return {
    meter: item.meter,
    unitNanos: BigInt(item.unitNanos),
    per: BigInt(item.per),
    ...(item.tier ? { tier: item.tier as Prisma.InputJsonValue } : {}),
    ...(item.billingIncrement
      ? { billingIncrement: BigInt(item.billingIncrement) }
      : {}),
    ...(item.minBillableUnits
      ? { minBillableUnits: BigInt(item.minBillableUnits) }
      : {}),
  };
}

@Injectable()
export class PricingSyncService {
  constructor(@Inject(Database) private readonly db: Database) {}

  private async fetchJson(url: string): Promise<unknown> {
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        headers: { Accept: "application/json" },
      });
      if (!response.ok) {
        throw new BadGatewayException({ code: "PRICING_SYNC_FETCH_FAILED" });
      }
      return await response.json();
    } catch (error) {
      if (error instanceof BadGatewayException) throw error;
      throw new BadGatewayException({ code: "PRICING_SYNC_FETCH_FAILED" });
    }
  }

  async preview(
    source: PricingSyncSource,
  ): Promise<PricingSyncPreviewResponse> {
    const url =
      source === "openrouter" ? OPENROUTER_MODELS_URL : LITELLM_PRICES_URL;
    const raw = await this.fetchJson(url);

    let externalModels: ParsedExternalModel[];
    if (source === "openrouter") {
      externalModels = parseOpenRouterDump(raw);
    } else {
      if (!isRecord(raw)) {
        throw new BadGatewayException({ code: "PRICING_SYNC_FETCH_FAILED" });
      }
      externalModels = parseLiteLlmDump(raw);
    }

    const existingModels = await this.db.aiModel.findMany({
      include: {
        priceVersions: {
          include: {
            items: true,
          },
        },
      },
    });

    return computePricingSyncDiff(
      source,
      externalModels,
      existingModels.map((model) => ({
        ...model,
        kind: aiModelKindSchema.parse(model.kind),
        ...legacyModelCapabilities(model.capabilities),
      })),
    );
  }

  async apply(
    input: PricingSyncApplyRequest,
    actorIdentityId: string,
  ): Promise<PricingSyncApplyResponse> {
    const priceSource = input.source === "openrouter" ? "provider_api" : "sync";
    const now = new Date();

    return this.db.$transaction(async (tx) => {
      let createdModels = 0;
      let updatedPrices = 0;

      for (const item of input.createModels) {
        const existing = await tx.aiModel.findUnique({
          where: {
            provider_model_variant: {
              provider: item.provider,
              model: item.model,
              variant: item.variant,
            },
          },
          select: { id: true },
        });
        if (existing) continue;

        const created = await tx.aiModel.create({
          data: {
            provider: item.provider,
            model: item.model,
            variant: item.variant,
            kind: item.kind,
            status: "active",
            displayName: item.displayName ?? null,
            capabilities: legacyModelCapabilitiesSchema.parse(item),
          },
          select: { id: true },
        });

        const createdVersion = await tx.modelPriceVersion.create({
          data: {
            modelId: created.id,
            version: 1,
            effectiveFrom: now,
            publishedAt: null,
            source: priceSource,
            approvedBy: actorIdentityId,
            items: {
              create: item.items.map(toPrismaPriceItemCreate),
            },
          },
          select: { id: true },
        });

        await tx.modelPriceVersion.update({
          where: { id: createdVersion.id },
          data: { publishedAt: now },
        });
        createdModels += 1;
      }

      for (const update of input.updatePrices) {
        const model = await tx.aiModel.findUnique({
          where: { id: update.modelId },
          include: {
            priceVersions: {
              include: { items: true },
            },
          },
        });
        if (!model) continue;

        const nextVersion =
          Math.max(...model.priceVersions.map((v) => v.version), 0) + 1;
        const effectiveVersion = getEffectivePriceVersion(
          model.priceVersions,
          now,
        );
        const existingTieredItems = (effectiveVersion?.items ?? [])
          .filter((item) => item.tier !== null)
          .map((item) => ({
            meter: item.meter,
            unitNanos: item.unitNanos,
            per: item.per,
            tier: item.tier as Prisma.InputJsonValue,
            billingIncrement: item.billingIncrement,
            ...(item.minBillableUnits !== null
              ? { minBillableUnits: item.minBillableUnits }
              : {}),
          }));

        const createdVersion = await tx.modelPriceVersion.create({
          data: {
            modelId: model.id,
            version: nextVersion,
            effectiveFrom: now,
            publishedAt: null,
            source: priceSource,
            approvedBy: actorIdentityId,
            items: {
              create: [
                ...update.items.map(toPrismaPriceItemCreate),
                ...existingTieredItems,
              ],
            },
          },
          select: { id: true },
        });

        await tx.modelPriceVersion.update({
          where: { id: createdVersion.id },
          data: { publishedAt: now },
        });
        updatedPrices += 1;
      }

      let deprecatedModels = 0;
      if (input.deprecateModelIds.length > 0) {
        const updated = await tx.aiModel.updateMany({
          where: {
            id: { in: input.deprecateModelIds },
            status: "active",
          },
          data: {
            status: "deprecated",
          },
        });
        deprecatedModels = updated.count;
      }

      await tx.adminAuditLog.create({
        data: {
          actorIdentityId,
          action: "pricingSync",
          targetType: "aiModel",
          targetId: input.source,
          after: {
            source: input.source,
            createdModels,
            updatedPrices,
            deprecatedModels,
          },
        },
      });

      return { createdModels, updatedPrices, deprecatedModels };
    });
  }
}
