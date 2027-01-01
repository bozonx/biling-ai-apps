<script setup lang="ts">
import type {
  PricingSyncApplyRequest,
  PricingSyncDeprecationReason,
  PricingSyncDiffEntry,
  PricingSyncDiffStatus,
  PricingSyncPreviewResponse,
  PricingSyncPriceItem,
  PricingSyncSource,
} from "@billing/contracts";
import { errorMessageKey } from "~/utils/api-error";
import { defineLocaleKeys, localeKeyFor } from "~/utils/locale-keys";
import { parseModelPriceItems } from "~/utils/model-helpers";

const emit = defineEmits<{
  (e: "success"): void;
}>();

const isOpen = defineModel<boolean>("open", { default: false });

const { t } = useI18n();
const toast = useToast();
const admin = useAdminStore();

const activeTab = ref<PricingSyncSource>("litellm");

interface TabState {
  loading: boolean;
  error: string;
  preview: PricingSyncPreviewResponse | null;
  selectedKeys: Set<string>;
  search: string;
  statusFilters: PricingSyncDiffStatus[];
  providerFilters: string[];
}

function createTabState(): TabState {
  return {
    loading: false,
    error: "",
    preview: null,
    selectedKeys: new Set<string>(),
    search: "",
    statusFilters: [],
    providerFilters: [],
  };
}

const tabStates = reactive<Record<PricingSyncSource, TabState>>({
  litellm: createTabState(),
  openrouter: createTabState(),
});

const isApplying = ref(false);
const applyError = ref("");

const currentState = computed(() => tabStates[activeTab.value]);

const tabItems = computed(() => [
  {
    value: "litellm",
    label: t("admin.routes.pricingSync.tabLitellm"),
  },
  {
    value: "openrouter",
    label: t("admin.routes.pricingSync.tabOpenRouter"),
  },
]);

const diffStatusLocaleKeys = defineLocaleKeys({
  new: "admin.routes.pricingSync.status.new",
  price_changed: "admin.routes.pricingSync.status.price_changed",
  up_to_date: "admin.routes.pricingSync.status.up_to_date",
  deprecated: "admin.routes.pricingSync.status.deprecated",
});

const deprecationReasonLocaleKeys = defineLocaleKeys({
  deprecation_date: "admin.routes.pricingSync.reason.deprecation_date",
  missing_from_source: "admin.routes.pricingSync.reason.missing_from_source",
});

function entryProviderGroup(
  entry: PricingSyncDiffEntry,
  source: PricingSyncSource,
): string {
  if (source === "openrouter") {
    const slashIdx = entry.model.indexOf("/");
    if (slashIdx > 0) {
      return entry.model.slice(0, slashIdx);
    }
  }
  return entry.provider;
}

const providerFilterOptions = computed(() => {
  const preview = currentState.value.preview;
  if (!preview) return [];
  const providers = Array.from(
    new Set(
      preview.entries.map((entry) =>
        entryProviderGroup(entry, activeTab.value),
      ),
    ),
  ).sort();
  return providers.map((p) => ({ label: p, value: p }));
});

const filteredEntries = computed(() => {
  const state = currentState.value;
  if (!state.preview) return [];
  const query = state.search.trim().toLowerCase();
  const statusSet = new Set(state.statusFilters);
  const providerSet = new Set(state.providerFilters);

  return state.preview.entries.filter((entry) => {
    if (statusSet.size > 0 && !statusSet.has(entry.status)) {
      return false;
    }
    if (
      providerSet.size > 0 &&
      !providerSet.has(entryProviderGroup(entry, activeTab.value))
    ) {
      return false;
    }
    if (query) {
      const hay =
        `${entry.provider} ${entry.model} ${entry.displayName ?? ""}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });
});

const filteredStatusCounts = computed(() => {
  const counts = {
    price_changed: 0,
    deprecated: 0,
    new: 0,
    up_to_date: 0,
  };
  for (const entry of filteredEntries.value) {
    counts[entry.status] += 1;
  }
  return counts;
});

function toggleStatusFilter(status: PricingSyncDiffStatus) {
  const state = currentState.value;
  const idx = state.statusFilters.indexOf(status);
  if (idx >= 0) {
    state.statusFilters.splice(idx, 1);
  } else {
    state.statusFilters.push(status);
  }
}

function isStatusFilterActive(status: PricingSyncDiffStatus): boolean {
  return currentState.value.statusFilters.includes(status);
}

function summaryButtonVariant(
  status: PricingSyncDiffStatus,
): "solid" | "subtle" {
  return isStatusFilterActive(status) ? "solid" : "subtle";
}

function summaryButtonClass(status: PricingSyncDiffStatus): string {
  const hasFilter = currentState.value.statusFilters.length > 0;
  if (hasFilter && !isStatusFilterActive(status)) {
    return "opacity-60 hover:opacity-100 transition-opacity";
  }
  return "transition-opacity";
}

function isSelectable(entry: PricingSyncDiffEntry) {
  return (
    entry.status === "deprecated" ||
    (entry.status !== "up_to_date" && entry.proposedItems.length > 0)
  );
}

const selectableFilteredEntries = computed(() =>
  filteredEntries.value.filter(isSelectable),
);

const allSelectableChecked = computed(() => {
  const selectable = selectableFilteredEntries.value;
  if (selectable.length === 0) return false;
  return selectable.every((entry) =>
    currentState.value.selectedKeys.has(entry.key),
  );
});

const selectionCounts = computed(() => {
  const state = currentState.value;
  const counts = {
    create: 0,
    update: 0,
    deprecate: 0,
    total: 0,
  };
  if (!state.preview) return counts;
  for (const entry of state.preview.entries) {
    if (!state.selectedKeys.has(entry.key)) continue;
    if (entry.status === "new") counts.create += 1;
    else if (entry.status === "price_changed") counts.update += 1;
    else if (entry.status === "deprecated") counts.deprecate += 1;
  }
  counts.total = counts.create + counts.update + counts.deprecate;
  return counts;
});

function statusBadgeColor(
  status: PricingSyncDiffStatus,
): "info" | "warning" | "neutral" | "error" {
  switch (status) {
    case "new":
      return "info";
    case "price_changed":
      return "warning";
    case "deprecated":
      return "error";
    case "up_to_date":
      return "neutral";
  }
}

function formatPriceLine(items: PricingSyncPriceItem[]): string {
  if (items.length === 0) return "—";
  const parsed = parseModelPriceItems(items);
  const parts: string[] = [];
  const handledMeters = new Set<string>();
  if (parsed.inputPer1M !== undefined) {
    parts.push(`in $${formatUsd(parsed.inputPer1M)}`);
    handledMeters.add("input_tokens");
  }
  if (parsed.outputPer1M !== undefined) {
    parts.push(`out $${formatUsd(parsed.outputPer1M)}`);
    handledMeters.add("output_tokens");
  }
  if (parsed.cachedInputPer1M !== undefined) {
    parts.push(`cache $${formatUsd(parsed.cachedInputPer1M)}`);
    handledMeters.add("cached_input_tokens");
  }
  if (parsed.cacheWritePer1M !== undefined) {
    parts.push(`cache-w $${formatUsd(parsed.cacheWritePer1M)}`);
    handledMeters.add("cache_write_tokens");
  }
  if (parsed.audioInputPer1M !== undefined) {
    parts.push(`audio-in $${formatUsd(parsed.audioInputPer1M)}`);
    handledMeters.add("audio_input_tokens");
  }
  if (parsed.reasoningPer1M !== undefined) {
    parts.push(`reasoning $${formatUsd(parsed.reasoningPer1M)}`);
    handledMeters.add("reasoning_tokens");
  }
  if (parsed.audioPerMin !== undefined) {
    parts.push(
      parsed.audioMinBillableSeconds
        ? `$${formatUsd(parsed.audioPerMin)}/min (min ${parsed.audioMinBillableSeconds}s)`
        : `$${formatUsd(parsed.audioPerMin)}/min`,
    );
    handledMeters.add("audio_seconds");
  }
  if (parsed.charactersPer1M !== undefined) {
    parts.push(`$${formatUsd(parsed.charactersPer1M)}/1M chars`);
    handledMeters.add("characters");
  }
  for (const detail of parsed.details) {
    if (handledMeters.has(detail.meter)) continue;
    parts.push(`${detail.meter}: ${detail.formatted}`);
  }
  return parts.length > 0 ? parts.join(" · ") : "—";
}

function formatUsd(value: number): string {
  return value >= 1 ? value.toFixed(2) : value.toFixed(4);
}

function formatContext(tokens: number | null): string | null {
  if (!tokens) return null;
  if (tokens >= 1_000_000) return `${+(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}k`;
  return String(tokens);
}

function toggleEntry(entry: PricingSyncDiffEntry, checked: boolean) {
  if (!isSelectable(entry)) return;
  const next = new Set(currentState.value.selectedKeys);
  if (checked) next.add(entry.key);
  else next.delete(entry.key);
  currentState.value.selectedKeys = next;
}

function toggleAllFiltered(checked: boolean) {
  const next = new Set(currentState.value.selectedKeys);
  for (const entry of selectableFilteredEntries.value) {
    if (checked) next.add(entry.key);
    else next.delete(entry.key);
  }
  currentState.value.selectedKeys = next;
}

function selectByStatus(status: "price_changed" | "deprecated" | "new") {
  const state = currentState.value;
  if (!state.preview) return;
  const next = new Set(state.selectedKeys);
  for (const entry of filteredEntries.value) {
    if (entry.status === status && isSelectable(entry)) next.add(entry.key);
  }
  state.selectedKeys = next;
}

function clearSelection() {
  currentState.value.selectedKeys = new Set<string>();
}

function deprecationReasonText(reason: PricingSyncDeprecationReason): string {
  return t(localeKeyFor(deprecationReasonLocaleKeys, reason));
}

async function fetchPrices() {
  const source = activeTab.value;
  const state = tabStates[source];
  state.loading = true;
  state.error = "";
  applyError.value = "";
  try {
    const preview = await admin.previewPricingSync(source);
    state.preview = preview;
    state.selectedKeys = new Set<string>();
    state.statusFilters = [];
    state.providerFilters = [];
  } catch (err) {
    state.error = t(errorMessageKey(err));
  } finally {
    state.loading = false;
  }
}

async function applySelected() {
  const source = activeTab.value;
  const state = tabStates[source];
  if (!state.preview || selectionCounts.value.total === 0) return;

  const createModels: PricingSyncApplyRequest["createModels"] = [];
  const updatePrices: PricingSyncApplyRequest["updatePrices"] = [];
  const deprecateModelIds: string[] = [];

  for (const entry of state.preview.entries) {
    if (!state.selectedKeys.has(entry.key)) continue;
    if (entry.status === "new") {
      createModels.push({
        provider: entry.provider,
        model: entry.model,
        variant: entry.variant,
        kind: entry.kind,
        displayName: entry.displayName,
        contextWindowTokens: entry.contextWindowTokens,
        maxOutputTokens: entry.maxOutputTokens,
        canUseImages: entry.canUseImages,
        canUseAudio: entry.canUseAudio,
        canUseVideo: entry.canUseVideo,
        canUsePdf: entry.canUsePdf,
        canUseTools: entry.canUseTools,
        supportsReasoning: entry.supportsReasoning,
        supportsStructuredOutput: entry.supportsStructuredOutput,
        supportsWebSearch: entry.supportsWebSearch,
        supportsDiarization: entry.supportsDiarization,
        items: entry.proposedItems,
      });
    } else if (entry.status === "price_changed" && entry.existingModelId) {
      updatePrices.push({
        modelId: entry.existingModelId,
        items: entry.proposedItems,
      });
    } else if (entry.status === "deprecated" && entry.existingModelId) {
      deprecateModelIds.push(entry.existingModelId);
    }
  }

  isApplying.value = true;
  applyError.value = "";
  try {
    const result = await admin.applyPricingSync({
      source,
      createModels,
      updatePrices,
      deprecateModelIds,
    });
    toast.add({
      title: t("admin.routes.pricingSync.appliedTitle"),
      description: t("admin.routes.pricingSync.appliedDescription", {
        created: result.createdModels,
        updated: result.updatedPrices,
        deprecated: result.deprecatedModels,
      }),
      color: "success",
    });
    state.selectedKeys = new Set<string>();
    state.preview = null;
    emit("success");
    isOpen.value = false;
  } catch (err) {
    applyError.value = t(errorMessageKey(err));
  } finally {
    isApplying.value = false;
  }
}

watch(activeTab, () => {
  applyError.value = "";
});
</script>

<template>
  <AppModal
    v-model:open="isOpen"
    :title="t('admin.routes.pricingSync.title')"
    :description="t('admin.routes.pricingSync.description')"
    size="2xl"
    :ui="{
      content: 'sm:max-w-5xl max-h-[90vh]',
      body: 'flex flex-col overflow-hidden',
    }"
    :prevent-close="isApplying"
  >
    <div class="flex flex-col min-h-0 flex-1 gap-4">
      <div
        class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 shrink-0"
      >
        <UTabs v-model="activeTab" :items="tabItems" :content="false" />

        <UButton
          color="primary"
          icon="i-lucide-refresh-cw"
          size="sm"
          :loading="currentState.loading"
          :disabled="isApplying"
          @click="fetchPrices"
        >
          {{ t("admin.routes.pricingSync.fetchButton") }}
        </UButton>
      </div>

      <UAlert
        v-if="currentState.error"
        color="error"
        variant="subtle"
        icon="i-lucide-alert-circle"
        :title="currentState.error"
      />

      <UAlert
        v-if="applyError"
        color="error"
        variant="subtle"
        icon="i-lucide-alert-circle"
        :title="applyError"
      />

      <div
        v-if="!currentState.preview && !currentState.loading"
        class="rounded-lg border border-dashed border-default px-6 py-12 text-center space-y-2"
      >
        <UIcon
          name="i-lucide-cloud-download"
          class="size-8 text-muted mx-auto"
        />
        <p class="text-sm font-medium text-highlighted">
          {{
            activeTab === "litellm"
              ? t("admin.routes.pricingSync.emptyLitellmTitle")
              : t("admin.routes.pricingSync.emptyOpenRouterTitle")
          }}
        </p>
        <p class="text-xs text-muted max-w-md mx-auto">
          {{ t("admin.routes.pricingSync.emptyHint") }}
        </p>
      </div>

      <template v-else-if="currentState.preview">
        <!-- Summary badges (clickable multi-select status filters) -->
        <div class="flex flex-wrap items-center gap-2 text-xs shrink-0">
          <UButton
            size="xs"
            color="warning"
            :variant="summaryButtonVariant('price_changed')"
            :class="summaryButtonClass('price_changed')"
            @click="toggleStatusFilter('price_changed')"
          >
            {{
              t("admin.routes.pricingSync.summaryPriceChanged", {
                count: currentState.preview.counts.priceChanged,
              })
            }}
          </UButton>
          <UButton
            size="xs"
            color="error"
            :variant="summaryButtonVariant('deprecated')"
            :class="summaryButtonClass('deprecated')"
            @click="toggleStatusFilter('deprecated')"
          >
            {{
              t("admin.routes.pricingSync.summaryDeprecated", {
                count: currentState.preview.counts.deprecated,
              })
            }}
          </UButton>
          <UButton
            size="xs"
            color="info"
            :variant="summaryButtonVariant('new')"
            :class="summaryButtonClass('new')"
            @click="toggleStatusFilter('new')"
          >
            {{
              t("admin.routes.pricingSync.summaryNew", {
                count: currentState.preview.counts.new,
              })
            }}
          </UButton>
          <UButton
            size="xs"
            color="neutral"
            :variant="summaryButtonVariant('up_to_date')"
            :class="summaryButtonClass('up_to_date')"
            @click="toggleStatusFilter('up_to_date')"
          >
            {{
              t("admin.routes.pricingSync.summaryUpToDate", {
                count: currentState.preview.counts.upToDate,
              })
            }}
          </UButton>

          <span class="text-muted ml-auto">
            {{ t("admin.routes.pricingSync.quickSelect") }}:
          </span>
          <UButton
            v-if="filteredStatusCounts.price_changed > 0"
            size="xs"
            color="warning"
            variant="ghost"
            @click="selectByStatus('price_changed')"
          >
            {{ t(localeKeyFor(diffStatusLocaleKeys, "price_changed")) }}
          </UButton>
          <UButton
            v-if="filteredStatusCounts.deprecated > 0"
            size="xs"
            color="error"
            variant="ghost"
            @click="selectByStatus('deprecated')"
          >
            {{ t(localeKeyFor(diffStatusLocaleKeys, "deprecated")) }}
          </UButton>
          <UButton
            v-if="selectionCounts.total > 0"
            size="xs"
            color="neutral"
            variant="ghost"
            @click="clearSelection"
          >
            {{ t("admin.routes.pricingSync.clearSelection") }}
          </UButton>
        </div>

        <UAlert
          v-if="activeTab === 'openrouter'"
          class="shrink-0"
          color="info"
          variant="subtle"
          icon="i-lucide-info"
          :title="t('admin.routes.providerCostHint')"
        />

        <UAlert
          v-if="currentState.preview.uncoveredProviders.length > 0"
          class="shrink-0"
          color="info"
          variant="subtle"
          icon="i-lucide-info"
          :title="
            t('admin.routes.pricingSync.uncoveredProvidersNotice', {
              providers: currentState.preview.uncoveredProviders.join(', '),
            })
          "
        />

        <!-- Filters -->
        <div class="flex flex-wrap items-center gap-2 shrink-0">
          <UInput
            v-model="currentState.search"
            icon="i-lucide-search"
            size="xs"
            :placeholder="t('admin.routes.searchPlaceholder')"
            class="w-56"
          />
          <USelectMenu
            v-if="providerFilterOptions.length > 1"
            v-model="currentState.providerFilters"
            :items="providerFilterOptions"
            value-key="value"
            multiple
            size="xs"
            :placeholder="t('admin.routes.allProviders')"
            class="w-48"
          />
          <span class="text-xs text-muted ml-auto">
            {{
              t("admin.routes.pricingSync.showingCount", {
                shown: filteredEntries.length,
                total: currentState.preview.entries.length,
              })
            }}
          </span>
        </div>

        <!-- Diff Table -->
        <div
          class="flex-1 min-h-0 overflow-y-auto rounded-lg border border-default"
        >
          <table class="w-full text-left text-xs">
            <thead
              class="sticky top-0 z-10 bg-elevated border-b border-default text-muted"
            >
              <tr>
                <th class="w-10 px-3 py-2">
                  <UCheckbox
                    :model-value="allSelectableChecked"
                    :disabled="selectableFilteredEntries.length === 0"
                    @update:model-value="
                      (val) => toggleAllFiltered(val === true)
                    "
                  />
                </th>
                <th class="px-3 py-2 font-medium">
                  {{ t("admin.routes.pricingSync.colModel") }}
                </th>
                <th class="px-3 py-2 font-medium">
                  {{ t("admin.routes.pricingSync.colStatus") }}
                </th>
                <th class="px-3 py-2 font-medium">
                  {{ t("admin.routes.pricingSync.colPrice") }}
                </th>
              </tr>
            </thead>
            <tbody class="divide-y divide-default">
              <tr v-if="filteredEntries.length === 0">
                <td colspan="4" class="px-3 py-8 text-center text-muted">
                  {{ t("admin.routes.pricingSync.noMatches") }}
                </td>
              </tr>
              <tr
                v-for="entry in filteredEntries"
                :key="entry.key"
                :class="[
                  entry.status === 'up_to_date'
                    ? 'opacity-55'
                    : 'hover:bg-elevated/50',
                ]"
              >
                <td class="px-3 py-2 align-top">
                  <UCheckbox
                    :model-value="currentState.selectedKeys.has(entry.key)"
                    :disabled="!isSelectable(entry)"
                    @update:model-value="
                      (val) => toggleEntry(entry, val === true)
                    "
                  />
                </td>
                <td class="px-3 py-2 align-top">
                  <div class="flex flex-wrap items-center gap-1.5">
                    <span class="font-mono text-[11px] text-muted">
                      {{ entry.provider }}
                    </span>
                    <span class="font-medium text-highlighted font-mono">
                      {{ entry.model }}
                    </span>
                    <UBadge color="neutral" variant="outline" size="xs">
                      {{ entry.kind }}
                    </UBadge>
                  </div>
                  <div
                    class="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-muted"
                  >
                    <span v-if="formatContext(entry.contextWindowTokens)">
                      {{ formatContext(entry.contextWindowTokens) }} ctx
                    </span>
                    <UBadge
                      v-if="entry.canUseImages"
                      color="neutral"
                      variant="subtle"
                      size="xs"
                    >
                      {{ t("admin.routes.capImages") }}
                    </UBadge>
                    <UBadge
                      v-if="entry.canUseAudio"
                      color="neutral"
                      variant="subtle"
                      size="xs"
                    >
                      {{ t("admin.routes.capAudio") }}
                    </UBadge>
                    <UBadge
                      v-if="entry.canUseVideo"
                      color="neutral"
                      variant="subtle"
                      size="xs"
                    >
                      {{ t("admin.routes.capVideo") }}
                    </UBadge>
                    <UBadge
                      v-if="entry.canUsePdf"
                      color="neutral"
                      variant="subtle"
                      size="xs"
                    >
                      {{ t("admin.routes.capPdf") }}
                    </UBadge>
                    <UBadge
                      v-if="entry.canUseTools"
                      color="neutral"
                      variant="subtle"
                      size="xs"
                    >
                      {{ t("admin.routes.capTools") }}
                    </UBadge>
                    <UBadge
                      v-if="entry.supportsReasoning"
                      color="neutral"
                      variant="subtle"
                      size="xs"
                    >
                      {{ t("admin.routes.capReasoning") }}
                    </UBadge>
                    <UBadge
                      v-if="entry.supportsStructuredOutput"
                      color="neutral"
                      variant="subtle"
                      size="xs"
                    >
                      {{ t("admin.routes.capStructuredOutput") }}
                    </UBadge>
                    <UBadge
                      v-if="entry.supportsWebSearch"
                      color="neutral"
                      variant="subtle"
                      size="xs"
                    >
                      {{ t("admin.routes.capWebSearch") }}
                    </UBadge>
                    <UBadge
                      v-if="entry.supportsDiarization"
                      color="neutral"
                      variant="subtle"
                      size="xs"
                    >
                      {{ t("admin.routes.capDiarization") }}
                    </UBadge>
                  </div>
                </td>
                <td class="px-3 py-2 align-top whitespace-nowrap">
                  <UBadge
                    :color="statusBadgeColor(entry.status)"
                    variant="subtle"
                    size="xs"
                  >
                    {{ t(localeKeyFor(diffStatusLocaleKeys, entry.status)) }}
                  </UBadge>
                  <div
                    v-if="entry.deprecationReason"
                    class="mt-1 text-[11px] text-muted"
                  >
                    {{ deprecationReasonText(entry.deprecationReason) }}
                    <span v-if="entry.deprecationDate">
                      ({{ entry.deprecationDate }})
                    </span>
                  </div>
                </td>
                <td class="px-3 py-2 align-top font-mono text-[11px]">
                  <template v-if="entry.status === 'price_changed'">
                    <div class="text-muted line-through">
                      {{ formatPriceLine(entry.currentItems) }}
                    </div>
                    <div class="text-warning font-medium">
                      {{ formatPriceLine(entry.proposedItems) }}
                    </div>
                  </template>
                  <template v-else-if="entry.status === 'deprecated'">
                    <div class="text-muted">
                      {{ formatPriceLine(entry.currentItems) }}
                    </div>
                  </template>
                  <template v-else>
                    <div class="text-highlighted">
                      {{ formatPriceLine(entry.proposedItems) }}
                    </div>
                  </template>
                  <div
                    v-if="entry.unmappedPriceFields?.length"
                    class="text-warning"
                  >
                    {{
                      t("admin.routes.pricingSync.unmappedPriceFields", {
                        fields: entry.unmappedPriceFields.join(", "),
                      })
                    }}
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>
    </div>

    <template #footer>
      <div class="flex flex-wrap items-center justify-between gap-3 w-full">
        <div class="text-xs text-muted">
          {{
            t("admin.routes.pricingSync.selectedSummary", {
              create: selectionCounts.create,
              update: selectionCounts.update,
              deprecate: selectionCounts.deprecate,
            })
          }}
        </div>
        <div class="flex items-center gap-2">
          <UButton
            color="neutral"
            variant="ghost"
            size="sm"
            :disabled="isApplying"
            @click="isOpen = false"
          >
            {{ t("common.cancel") }}
          </UButton>
          <UButton
            color="primary"
            size="sm"
            :loading="isApplying"
            :disabled="selectionCounts.total === 0 || currentState.loading"
            @click="applySelected"
          >
            {{ t("admin.routes.pricingSync.applyButton") }}
          </UButton>
        </div>
      </div>
    </template>
  </AppModal>
</template>
