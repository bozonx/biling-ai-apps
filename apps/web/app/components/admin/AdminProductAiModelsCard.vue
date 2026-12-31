<script setup lang="ts">
import type { AdminFieldScope } from "~/utils/admin-field-config";
import { formatCredits } from "~/utils/credits";
import {
  calcMarginPercent,
  formatMarkupTierSummary,
} from "~/utils/markup-helpers";
import {
  buildUnassignedCatalogModels,
  computeProductRelevantProviders,
} from "~/utils/model-helpers";

const props = defineProps<{
  productId: string;
  productModels: Array<Record<string, any>>;
  markups: Array<Record<string, any>>;
  margins: Array<Record<string, any>>;
  providerCredentials?: Array<Record<string, any>>;
  scope?: AdminFieldScope;
}>();

const { t, locale } = useI18n();
const admin = useAdminStore();

// Lookup map for AI models catalog
const modelsById = computed(() => {
  const map = new Map<string, Record<string, any>>();
  const list = admin.catalog.aiModels as Array<Record<string, any>> | undefined;
  for (const m of list ?? []) {
    if (m.id) map.set(String(m.id), m);
  }
  return map;
});

// Models that have at least one published ModelPriceVersion
const publishedPriceModelIds = computed(() => {
  const set = new Set<string>();
  const prices = admin.catalog.modelPrices as
    Array<Record<string, any>> | undefined;
  for (const p of prices ?? []) {
    if (p.modelId && p.publishedAt) {
      set.add(String(p.modelId));
    }
  }
  return set;
});

// Unassigned catalog models & new relevant models count
const relevantProviders = computed(() =>
  computeProductRelevantProviders(
    props.providerCredentials ?? [],
    props.productModels,
    modelsById.value,
  ),
);

const unassignedModels = computed(() =>
  buildUnassignedCatalogModels({
    aiModels: (admin.catalog.aiModels as Array<Record<string, any>>) ?? [],
    productModels: props.productModels,
    modelPrices:
      (admin.catalog.modelPrices as Array<Record<string, any>>) ?? [],
    relevantProviders: relevantProviders.value,
  }),
);

const availableModelsCount = computed(() => unassignedModels.value.length);

const newRelevantModelsCount = computed(
  () =>
    unassignedModels.value.filter(
      (m) =>
        m.status === "active" &&
        m.hasPublishedPrice &&
        m.isNew &&
        (relevantProviders.value.size === 0 || m.isProductProvider),
    ).length,
);

// Sorted markups (newest version first)
const sortedMarkups = computed(() =>
  [...props.markups].sort(
    (a, b) => Number(b.version ?? 0) - Number(a.version ?? 0),
  ),
);

const nextMarkupVersion = computed(() => {
  const maxVer = sortedMarkups.value.reduce(
    (max, m) => Math.max(max, Number(m.version ?? 0)),
    0,
  );
  return maxVer + 1;
});

const activeMarkup = computed(() => {
  const now = Date.now();
  const effectivePublished = sortedMarkups.value.find(
    (m) =>
      Boolean(m.publishedAt) &&
      (!m.effectiveFrom || new Date(String(m.effectiveFrom)).getTime() <= now),
  );
  if (effectivePublished) return effectivePublished;
  const anyPublished = sortedMarkups.value.find((m) => Boolean(m.publishedAt));
  return anyPublished ?? sortedMarkups.value[0] ?? null;
});

const showAllMarkups = ref(false);

// Period filter for margins
type MarginPeriod = "7d" | "30d" | "90d" | "all";
const selectedPeriod = ref<MarginPeriod>("all");
const periodMargins = ref<Array<Record<string, any>>>([]);
const isLoadingMargins = ref(false);
let marginRequestSeq = 0;

const periodOptions = computed<Array<{ value: MarginPeriod; label: string }>>(
  () => [
    { value: "7d", label: t("admin.productDetail.aiEconomy.periods.7d") },
    { value: "30d", label: t("admin.productDetail.aiEconomy.periods.30d") },
    { value: "90d", label: t("admin.productDetail.aiEconomy.periods.90d") },
    { value: "all", label: t("admin.productDetail.aiEconomy.periods.all") },
  ],
);

async function loadPeriodMargins() {
  const period = selectedPeriod.value;
  if (period === "all") {
    periodMargins.value = [];
    return;
  }
  const days = period === "7d" ? 7 : period === "30d" ? 30 : 90;
  const from = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const seq = ++marginRequestSeq;
  isLoadingMargins.value = true;
  try {
    const rows = await admin.fetchMargin({
      productId: props.productId,
      from,
    });
    if (seq === marginRequestSeq) {
      periodMargins.value = rows;
    }
  } catch {
    if (seq === marginRequestSeq) {
      periodMargins.value = [];
    }
  } finally {
    if (seq === marginRequestSeq) {
      isLoadingMargins.value = false;
    }
  }
}

watch([selectedPeriod, () => props.productId], () => {
  void loadPeriodMargins();
});

const activeMargins = computed(() =>
  selectedPeriod.value === "all" ? props.margins : periodMargins.value,
);

interface UnifiedModelRow {
  key: string;
  modelId: string | null;
  provider: string;
  model: string;
  variant: string | null;
  globalStatus: string | null;
  assigned: boolean;
  isActive: boolean;
  hasPublishedPrice: boolean;
  requiresEntries: Array<{ key: string; value: string }>;
  productModel?: Record<string, any>;
  requests: number;
  creditsChargedMilli: string;
  valueNanos: number;
  costNanos: number;
  marginNanos: number;
  marginPercent: number | null;
}

interface AggregatedMargin {
  provider?: unknown;
  model?: unknown;
  requests: number;
  creditsChargedMilli: bigint;
  valueNanos: number;
  costNanos: number;
  marginNanos: number;
}

function extractRequiresEntries(
  requires: unknown,
): Array<{ key: string; value: string }> {
  if (!requires || typeof requires !== "object" || Array.isArray(requires)) {
    return [];
  }
  return Object.entries(requires as Record<string, unknown>)
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([key, value]) => ({
      key,
      value: typeof value === "object" ? JSON.stringify(value) : String(value),
    }));
}

const unifiedRows = computed<UnifiedModelRow[]>(() => {
  const marginByModelId = new Map<string, AggregatedMargin>();
  const orphanMargins: Array<Record<string, any>> = [];

  for (const mg of activeMargins.value) {
    if (mg.modelId) {
      const mid = String(mg.modelId);
      const existing = marginByModelId.get(mid);
      const credits = BigInt(String(mg.creditsChargedMilli ?? "0"));
      if (existing) {
        existing.requests += Number(mg.requests ?? 0);
        existing.creditsChargedMilli += credits;
        existing.valueNanos += Number(mg.valueNanos ?? 0);
        existing.costNanos += Number(mg.costNanos ?? 0);
        existing.marginNanos += Number(mg.marginNanos ?? 0);
      } else {
        marginByModelId.set(mid, {
          provider: mg.provider,
          model: mg.model,
          requests: Number(mg.requests ?? 0),
          creditsChargedMilli: credits,
          valueNanos: Number(mg.valueNanos ?? 0),
          costNanos: Number(mg.costNanos ?? 0),
          marginNanos: Number(mg.marginNanos ?? 0),
        });
      }
    } else {
      orphanMargins.push(mg);
    }
  }

  const seenModelIds = new Set<string>();
  const rows: UnifiedModelRow[] = [];

  for (const pm of props.productModels) {
    const mid = String(pm.modelId ?? "");
    seenModelIds.add(mid);
    const aiModel = modelsById.value.get(mid);
    const mg = marginByModelId.get(mid);
    const valueNanos = mg?.valueNanos ?? 0;
    const marginNanos = mg?.marginNanos ?? 0;

    rows.push({
      key: `pm-${mid}`,
      modelId: mid || null,
      provider: String(aiModel?.provider ?? mg?.provider ?? "—"),
      model: String(aiModel?.model ?? mg?.model ?? mid),
      variant: aiModel?.variant ? String(aiModel.variant) : null,
      globalStatus: aiModel?.status ? String(aiModel.status) : null,
      assigned: true,
      isActive: Boolean(pm.isActive),
      hasPublishedPrice: mid ? publishedPriceModelIds.value.has(mid) : false,
      requiresEntries: extractRequiresEntries(pm.requires),
      productModel: pm,
      requests: mg?.requests ?? 0,
      creditsChargedMilli: (mg?.creditsChargedMilli ?? 0n).toString(),
      valueNanos,
      costNanos: mg?.costNanos ?? 0,
      marginNanos,
      marginPercent: calcMarginPercent(valueNanos, marginNanos),
    });
  }

  // Include margin rows for models that are not currently assigned
  for (const [mid, mg] of marginByModelId.entries()) {
    if (seenModelIds.has(mid)) continue;
    const aiModel = modelsById.value.get(mid);
    rows.push({
      key: `mg-${mid}`,
      modelId: mid,
      provider: String(aiModel?.provider ?? mg.provider ?? "—"),
      model: String(aiModel?.model ?? mg.model ?? mid),
      variant: aiModel?.variant ? String(aiModel.variant) : null,
      globalStatus: aiModel?.status ? String(aiModel.status) : null,
      assigned: false,
      isActive: false,
      hasPublishedPrice: publishedPriceModelIds.value.has(mid),
      requiresEntries: [],
      requests: mg.requests,
      creditsChargedMilli: mg.creditsChargedMilli.toString(),
      valueNanos: mg.valueNanos,
      costNanos: mg.costNanos,
      marginNanos: mg.marginNanos,
      marginPercent: calcMarginPercent(mg.valueNanos, mg.marginNanos),
    });
  }

  for (let i = 0; i < orphanMargins.length; i++) {
    const mg = orphanMargins[i]!;
    const valueNanos = Number(mg.valueNanos ?? 0);
    const marginNanos = Number(mg.marginNanos ?? 0);
    rows.push({
      key: `mg-orphan-${i}`,
      modelId: null,
      provider: String(mg.provider ?? "—"),
      model: String(mg.model ?? "—"),
      variant: null,
      globalStatus: null,
      assigned: false,
      isActive: false,
      hasPublishedPrice: false,
      requiresEntries: [],
      requests: Number(mg.requests ?? 0),
      creditsChargedMilli: String(mg.creditsChargedMilli ?? "0"),
      valueNanos,
      costNanos: Number(mg.costNanos ?? 0),
      marginNanos,
      marginPercent: calcMarginPercent(valueNanos, marginNanos),
    });
  }

  return rows;
});

const totals = computed(() => {
  let requests = 0;
  let credits = 0n;
  let valueNanos = 0;
  let costNanos = 0;
  let marginNanos = 0;

  for (const row of unifiedRows.value) {
    requests += row.requests;
    credits += BigInt(row.creditsChargedMilli);
    valueNanos += row.valueNanos;
    costNanos += row.costNanos;
    marginNanos += row.marginNanos;
  }

  return {
    requests,
    creditsChargedMilli: credits.toString(),
    valueNanos,
    costNanos,
    marginNanos,
    marginPercent: calcMarginPercent(valueNanos, marginNanos),
  };
});

function formatUsdFromNanos(nanos: number): string {
  const sign = nanos < 0 ? "-" : "";
  return `${sign}$${(Math.abs(nanos) / 1_000_000_000).toFixed(4)}`;
}

function formatPercent(pct: number): string {
  return `${pct.toFixed(1)}%`;
}

function hasPositiveMinCharge(value: unknown): boolean {
  if (value === null || value === undefined || value === "") return false;
  try {
    return BigInt(String(value)) > 0n;
  } catch {
    return false;
  }
}

// ProductAiModel modal state (edit existing) + dedicated assign modal (create/batch)
const isModelModalOpen = ref(false);
const selectedProductModel = ref<Record<string, any>>({});
const isAssignModelsModalOpen = ref(false);

function openAssignModelModal() {
  isAssignModelsModalOpen.value = true;
}

function openEditModelModal(pm: Record<string, any>) {
  selectedProductModel.value = { ...pm };
  isModelModalOpen.value = true;
}

// Delete productAiModel confirmation
const modelToDelete = ref<Record<string, any> | null>(null);
const isDeleteModelOpen = ref(false);
const isDeletingModel = ref(false);

function openDeleteModelConfirm(pm: Record<string, any>) {
  modelToDelete.value = pm;
  isDeleteModelOpen.value = true;
}

async function confirmDeleteModel() {
  if (!modelToDelete.value) return;
  isDeletingModel.value = true;
  try {
    const ok = await admin.deleteEntity("productAiModel", undefined, {
      productId: modelToDelete.value.productId,
      modelId: modelToDelete.value.modelId,
    });
    if (ok) {
      isDeleteModelOpen.value = false;
      modelToDelete.value = null;
    }
  } finally {
    isDeletingModel.value = false;
  }
}

// Dedicated Markup modal state
const isMarkupModalOpen = ref(false);
const editingMarkup = ref<Record<string, any> | null>(null);
const cloneFromMarkup = ref<Record<string, any> | null>(null);
const publishingMarkupId = ref<string | null>(null);

function openCreateMarkupModal() {
  editingMarkup.value = null;
  cloneFromMarkup.value = null;
  isMarkupModalOpen.value = true;
}

function openEditMarkupModal(markup: Record<string, any>) {
  editingMarkup.value = { ...markup };
  cloneFromMarkup.value = null;
  isMarkupModalOpen.value = true;
}

function openCloneMarkupModal(markup: Record<string, any>) {
  editingMarkup.value = null;
  cloneFromMarkup.value = { ...markup };
  isMarkupModalOpen.value = true;
}

async function onPublishMarkup(markup: Record<string, any>) {
  if (!markup.id) return;
  publishingMarkupId.value = String(markup.id);
  try {
    await admin.executeAction("publish", ["target", "id", "effectiveFrom"], {
      target: "markup",
      id: String(markup.id),
      effectiveFrom: markup.effectiveFrom
        ? String(markup.effectiveFrom)
        : new Date().toISOString(),
    });
  } finally {
    publishingMarkupId.value = null;
  }
}

// Delete markup confirmation
const markupToDelete = ref<Record<string, any> | null>(null);
const isDeleteMarkupOpen = ref(false);
const isDeletingMarkup = ref(false);

function openDeleteMarkupConfirm(markup: Record<string, any>) {
  markupToDelete.value = markup;
  isDeleteMarkupOpen.value = true;
}

async function confirmDeleteMarkup() {
  if (!markupToDelete.value?.id) return;
  isDeletingMarkup.value = true;
  try {
    const ok = await admin.deleteEntity("markup", markupToDelete.value.id);
    if (ok) {
      isDeleteMarkupOpen.value = false;
      markupToDelete.value = null;
    }
  } finally {
    isDeletingMarkup.value = false;
  }
}
</script>

<template>
  <UCard :ui="{ body: 'p-0' }">
    <template #header>
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="flex items-center gap-2">
          <h2 class="font-semibold text-base">
            {{ t("admin.productDetail.aiEconomy.title") }}
          </h2>
          <UBadge color="neutral" variant="subtle" size="sm">
            {{ unifiedRows.length }}
          </UBadge>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <UButton
            color="neutral"
            variant="soft"
            size="xs"
            icon="i-lucide-percent"
            @click="openCreateMarkupModal"
          >
            {{ t("admin.productDetail.aiEconomy.addMarkup") }}
          </UButton>
          <UButton
            v-if="newRelevantModelsCount > 0"
            color="info"
            variant="subtle"
            size="xs"
            icon="i-lucide-sparkles"
            @click="openAssignModelModal"
          >
            {{
              t("admin.productDetail.aiEconomy.newAvailableBadge", {
                count: newRelevantModelsCount,
              })
            }}
          </UButton>
          <UTooltip
            :text="t('admin.productDetail.aiEconomy.allModelsAssigned')"
            :disabled="availableModelsCount > 0"
          >
            <UButton
              color="primary"
              size="xs"
              icon="i-lucide-plus"
              :disabled="availableModelsCount === 0"
              @click="openAssignModelModal"
            >
              {{ t("admin.productDetail.aiEconomy.assignRoute") }}
            </UButton>
          </UTooltip>
        </div>
      </div>
    </template>

    <!-- Product-level Markup Policy Bar -->
    <div class="px-4 py-3 border-b border-default bg-muted/20 space-y-2">
      <div class="flex flex-wrap items-center justify-between gap-2 text-sm">
        <div class="flex flex-wrap items-center gap-2">
          <span class="font-medium text-default">
            {{ t("admin.productDetail.aiEconomy.markupPolicy") }}:
          </span>
          <template v-if="activeMarkup">
            <UBadge
              :color="activeMarkup.publishedAt ? 'success' : 'warning'"
              variant="subtle"
              size="xs"
            >
              v{{ activeMarkup.version }}
              ·
              {{
                activeMarkup.publishedAt
                  ? t("admin.productDetail.aiEconomy.published")
                  : t("admin.productDetail.aiEconomy.draft")
              }}
            </UBadge>
            <span class="text-xs text-muted">
              {{ t("admin.productDetail.aiEconomy.tiersLabel") }}:
              <span class="font-mono text-default">
                {{
                  formatMarkupTierSummary(
                    activeMarkup.tiers,
                    t("admin.productDetail.aiEconomy.fromCostPrefix"),
                  )
                }}
              </span>
            </span>
            <span
              v-if="hasPositiveMinCharge(activeMarkup.minChargeMilli)"
              class="text-xs text-muted"
            >
              ·
              {{
                t("admin.productDetail.aiEconomy.markupModal.minChargeCredits")
              }}:
              <span class="font-mono text-default">
                {{ formatCredits(String(activeMarkup.minChargeMilli), locale) }}
              </span>
            </span>
          </template>
          <span v-else class="text-xs text-muted">
            {{ t("admin.productDetail.aiEconomy.noMarkup") }}
          </span>
        </div>

        <div class="flex items-center gap-1">
          <UButton
            v-if="sortedMarkups.length > 0"
            color="neutral"
            variant="ghost"
            size="xs"
            :icon="
              showAllMarkups ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'
            "
            @click="showAllMarkups = !showAllMarkups"
          >
            {{
              t("admin.productDetail.aiEconomy.markupVersions", {
                count: sortedMarkups.length,
              })
            }}
          </UButton>
        </div>
      </div>

      <!-- Expandable markup versions list -->
      <div
        v-if="showAllMarkups && sortedMarkups.length > 0"
        class="pt-2 border-t border-default/60 space-y-1.5"
      >
        <div
          v-for="mk in sortedMarkups"
          :key="mk.id"
          class="flex flex-wrap items-center justify-between gap-2 text-xs py-1.5 px-2 rounded bg-default/60"
        >
          <div class="flex flex-wrap items-center gap-2">
            <UBadge
              :color="mk.publishedAt ? 'success' : 'warning'"
              variant="subtle"
              size="xs"
            >
              v{{ mk.version }} ·
              {{
                mk.publishedAt
                  ? t("admin.productDetail.aiEconomy.published")
                  : t("admin.productDetail.aiEconomy.draft")
              }}
            </UBadge>
            <span class="font-mono">
              {{
                formatMarkupTierSummary(
                  mk.tiers,
                  t("admin.productDetail.aiEconomy.fromCostPrefix"),
                )
              }}
            </span>
            <span
              v-if="hasPositiveMinCharge(mk.minChargeMilli)"
              class="text-muted"
            >
              min: {{ formatCredits(String(mk.minChargeMilli), locale) }}
            </span>
            <span v-if="mk.effectiveFrom" class="text-muted">
              <AppDateTime :value="String(mk.effectiveFrom)" />
            </span>
          </div>
          <div class="flex items-center gap-1">
            <!-- Draft actions: Publish, Edit, Delete -->
            <template v-if="!mk.publishedAt">
              <UButton
                color="success"
                variant="soft"
                size="xs"
                icon="i-lucide-rocket"
                :loading="publishingMarkupId === String(mk.id)"
                @click="onPublishMarkup(mk)"
              >
                {{ t("admin.productDetail.aiEconomy.publish") }}
              </UButton>
              <UButton
                color="neutral"
                variant="ghost"
                size="xs"
                icon="i-lucide-pencil"
                :aria-label="t('common.edit')"
                @click="openEditMarkupModal(mk)"
              />
              <UButton
                color="error"
                variant="ghost"
                size="xs"
                icon="i-lucide-trash-2"
                :aria-label="t('common.delete')"
                @click="openDeleteMarkupConfirm(mk)"
              />
            </template>
            <!-- Published actions: Clone into a new draft version -->
            <template v-else>
              <UButton
                color="neutral"
                variant="soft"
                size="xs"
                icon="i-lucide-copy-plus"
                @click="openCloneMarkupModal(mk)"
              >
                {{ t("admin.productDetail.aiEconomy.cloneVersion") }}
              </UButton>
            </template>
          </div>
        </div>
      </div>
    </div>

    <!-- Period filter bar -->
    <div
      class="px-4 py-2 border-b border-default flex flex-wrap items-center justify-between gap-2"
    >
      <div class="flex items-center gap-1">
        <UButton
          v-for="opt in periodOptions"
          :key="opt.value"
          size="xs"
          :color="selectedPeriod === opt.value ? 'primary' : 'neutral'"
          :variant="selectedPeriod === opt.value ? 'soft' : 'ghost'"
          @click="selectedPeriod = opt.value"
        >
          {{ opt.label }}
        </UButton>
      </div>
      <UIcon
        v-if="isLoadingMargins"
        name="i-lucide-loader-2"
        class="size-4 animate-spin text-muted"
      />
    </div>

    <!-- Unified AI Models + Margin Table -->
    <div v-if="unifiedRows.length === 0" class="py-10 px-4 text-center">
      <p class="text-sm text-muted">
        {{ t("admin.productDetail.aiEconomy.emptyRoutes") }}
      </p>
    </div>

    <div v-else class="overflow-x-auto">
      <table class="w-full text-sm">
        <thead>
          <tr class="border-b border-default text-left text-xs text-muted">
            <th class="py-2.5 px-4 font-medium">
              {{ t("admin.fields.modelId") }}
            </th>
            <th class="py-2.5 px-4 font-medium">
              {{ t("admin.fields.status") }}
            </th>
            <th class="py-2.5 px-4 font-medium text-right">
              {{ t("admin.fields.requests") }}
            </th>
            <th class="py-2.5 px-4 font-medium text-right">
              {{ t("admin.fields.creditsChargedMilli") }}
            </th>
            <th class="py-2.5 px-4 font-medium text-right">
              {{ t("admin.productDetail.aiEconomy.revenueUsd") }}
            </th>
            <th class="py-2.5 px-4 font-medium text-right">
              {{ t("admin.fields.costNanos") }}
            </th>
            <th class="py-2.5 px-4 font-medium text-right">
              {{ t("admin.fields.marginNanos") }}
            </th>
            <th class="py-2.5 px-4 font-medium text-right w-24" />
          </tr>
        </thead>
        <tbody class="divide-y divide-default">
          <tr
            v-for="row in unifiedRows"
            :key="row.key"
            class="hover:bg-muted/30 transition-colors"
          >
            <td class="py-2.5 px-4">
              <div class="flex flex-col gap-0.5">
                <NuxtLink
                  v-if="row.modelId"
                  :to="`/admin/models/${row.modelId}`"
                  class="font-medium text-primary hover:underline"
                >
                  {{ row.provider }} / {{ row.model }}
                </NuxtLink>
                <span v-else class="font-medium">
                  {{ row.provider }} / {{ row.model }}
                </span>
                <div class="flex flex-wrap items-center gap-1">
                  <span v-if="row.variant" class="text-xs text-muted font-mono">
                    {{ row.variant }}
                  </span>
                  <UBadge
                    v-if="row.assigned && row.modelId && !row.hasPublishedPrice"
                    color="warning"
                    variant="subtle"
                    size="xs"
                  >
                    {{ t("admin.productDetail.aiEconomy.noPublishedPrice") }}
                  </UBadge>
                  <UBadge
                    v-for="req in row.requiresEntries"
                    :key="req.key"
                    color="neutral"
                    variant="outline"
                    size="xs"
                    class="font-mono"
                  >
                    {{ req.key }}: {{ req.value }}
                  </UBadge>
                </div>
              </div>
            </td>
            <td class="py-2.5 px-4">
              <div class="flex flex-wrap items-center gap-1">
                <UBadge
                  v-if="row.assigned"
                  :color="
                    row.isActive && row.globalStatus !== 'disabled'
                      ? 'success'
                      : 'neutral'
                  "
                  variant="subtle"
                  size="xs"
                >
                  {{
                    row.isActive
                      ? t("admin.enums.active")
                      : t("admin.enums.disabled")
                  }}
                </UBadge>
                <UBadge v-else color="warning" variant="subtle" size="xs">
                  {{ t("admin.productDetail.aiEconomy.unassigned") }}
                </UBadge>
                <UBadge
                  v-if="row.globalStatus && row.globalStatus !== 'active'"
                  :color="
                    row.globalStatus === 'deprecated' ? 'warning' : 'error'
                  "
                  variant="subtle"
                  size="xs"
                >
                  {{ t(localeKeyFor(aiModelStatuses, row.globalStatus)) }}
                </UBadge>
              </div>
            </td>
            <td class="py-2.5 px-4 text-right font-mono text-xs">
              {{ row.requests.toLocaleString() }}
            </td>
            <td class="py-2.5 px-4 text-right font-mono text-xs">
              {{ formatCredits(row.creditsChargedMilli, locale) }}
            </td>
            <td class="py-2.5 px-4 text-right font-mono text-xs">
              {{ formatUsdFromNanos(row.valueNanos) }}
            </td>
            <td class="py-2.5 px-4 text-right font-mono text-xs">
              {{ formatUsdFromNanos(row.costNanos) }}
            </td>
            <td class="py-2.5 px-4 text-right font-mono text-xs">
              <div
                class="font-medium"
                :class="
                  row.marginNanos > 0
                    ? 'text-success'
                    : row.marginNanos < 0
                      ? 'text-error'
                      : 'text-muted'
                "
              >
                {{ formatUsdFromNanos(row.marginNanos) }}
              </div>
              <div
                v-if="row.marginPercent !== null"
                class="text-[11px] text-muted"
              >
                {{ formatPercent(row.marginPercent) }}
              </div>
            </td>
            <td class="py-2.5 px-4 text-right">
              <div
                v-if="row.assigned && row.productModel"
                class="flex items-center justify-end gap-1"
              >
                <UButton
                  color="neutral"
                  variant="ghost"
                  size="xs"
                  icon="i-lucide-pencil"
                  :aria-label="t('common.edit')"
                  @click="openEditModelModal(row.productModel)"
                />
                <UTooltip
                  :text="
                    row.requests > 0
                      ? t('admin.productDetail.aiEconomy.deleteDisabledHint')
                      : t('common.delete')
                  "
                >
                  <UButton
                    color="error"
                    variant="ghost"
                    size="xs"
                    icon="i-lucide-trash-2"
                    :disabled="row.requests > 0"
                    :aria-label="t('common.delete')"
                    @click="openDeleteModelConfirm(row.productModel)"
                  />
                </UTooltip>
              </div>
            </td>
          </tr>
        </tbody>
        <tfoot class="border-t-2 border-default bg-muted/20 font-medium">
          <tr class="text-xs">
            <td class="py-2.5 px-4" colspan="2">
              {{ t("admin.productDetail.aiEconomy.total") }}
            </td>
            <td class="py-2.5 px-4 text-right font-mono">
              {{ totals.requests.toLocaleString() }}
            </td>
            <td class="py-2.5 px-4 text-right font-mono">
              {{ formatCredits(totals.creditsChargedMilli, locale) }}
            </td>
            <td class="py-2.5 px-4 text-right font-mono">
              {{ formatUsdFromNanos(totals.valueNanos) }}
            </td>
            <td class="py-2.5 px-4 text-right font-mono">
              {{ formatUsdFromNanos(totals.costNanos) }}
            </td>
            <td class="py-2.5 px-4 text-right font-mono">
              <div
                :class="
                  totals.marginNanos > 0
                    ? 'text-success'
                    : totals.marginNanos < 0
                      ? 'text-error'
                      : 'text-muted'
                "
              >
                {{ formatUsdFromNanos(totals.marginNanos) }}
              </div>
              <div
                v-if="totals.marginPercent !== null"
                class="text-[11px] text-muted font-normal"
              >
                {{ formatPercent(totals.marginPercent) }}
              </div>
            </td>
            <td class="py-2.5 px-4" />
          </tr>
        </tfoot>
      </table>
    </div>
  </UCard>

  <!-- Assign Unassigned Product AI Models Modal (single & batch) -->
  <AdminProductAssignModelsModal
    v-model:open="isAssignModelsModalOpen"
    :product-id="productId"
    :product-models="productModels"
    :provider-credentials="providerCredentials"
  />

  <!-- Edit Existing Product AI Model Modal -->
  <AdminEntityModal
    v-model:open="isModelModalOpen"
    action="productAiModel"
    mode="edit"
    :initial-data="selectedProductModel"
    :locked-fields="['productId']"
    :scope="scope"
  />

  <!-- Dedicated Create / Edit / Clone Markup Modal -->
  <AdminMarkupModal
    v-model:open="isMarkupModalOpen"
    :product-id="productId"
    :next-version="nextMarkupVersion"
    :edit-markup="editingMarkup"
    :clone-from="cloneFromMarkup"
  />

  <!-- Delete Product AI Model Confirmation -->
  <UModal
    v-model:open="isDeleteModelOpen"
    :title="t('admin.deleteConfirmTitle')"
  >
    <template #body>
      <p class="text-sm text-muted">
        {{ t("admin.deleteConfirmDesc") }}
      </p>
    </template>
    <template #footer>
      <div class="flex justify-end gap-2">
        <UButton
          color="neutral"
          variant="ghost"
          @click="isDeleteModelOpen = false"
        >
          {{ t("common.cancel") }}
        </UButton>
        <UButton
          color="error"
          :loading="isDeletingModel"
          @click="confirmDeleteModel"
        >
          {{ t("common.delete") }}
        </UButton>
      </div>
    </template>
  </UModal>

  <!-- Delete Markup Confirmation -->
  <UModal
    v-model:open="isDeleteMarkupOpen"
    :title="t('admin.deleteConfirmTitle')"
  >
    <template #body>
      <p class="text-sm text-muted">
        {{ t("admin.deleteConfirmDesc") }}
      </p>
    </template>
    <template #footer>
      <div class="flex justify-end gap-2">
        <UButton
          color="neutral"
          variant="ghost"
          @click="isDeleteMarkupOpen = false"
        >
          {{ t("common.cancel") }}
        </UButton>
        <UButton
          color="error"
          :loading="isDeletingMarkup"
          @click="confirmDeleteMarkup"
        >
          {{ t("common.delete") }}
        </UButton>
      </div>
    </template>
  </UModal>
</template>
