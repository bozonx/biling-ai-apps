<script setup lang="ts">
import type { AdminFieldScope } from "~/utils/admin-field-config";
import { formatCredits } from "~/utils/credits";

const props = defineProps<{
  productId: string;
  productModels: Array<Record<string, any>>;
  markups: Array<Record<string, any>>;
  margins: Array<Record<string, any>>;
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

// Sorted markups (newest version first)
const sortedMarkups = computed(() =>
  [...props.markups].sort(
    (a, b) => Number(b.version ?? 0) - Number(a.version ?? 0),
  ),
);

const activeMarkup = computed(
  () =>
    sortedMarkups.value.find((m) => Boolean(m.publishedAt)) ??
    sortedMarkups.value[0] ??
    null,
);

const showAllMarkups = ref(false);

interface UnifiedModelRow {
  key: string;
  modelId: string | null;
  provider: string;
  model: string;
  variant: string | null;
  globalStatus: string | null;
  assigned: boolean;
  isActive: boolean;
  productModel?: Record<string, any>;
  requests: number;
  creditsChargedMilli: string;
  costNanos: number;
  marginNanos: number;
}

interface AggregatedMargin {
  provider?: unknown;
  model?: unknown;
  requests: number;
  creditsChargedMilli: bigint;
  costNanos: number;
  marginNanos: number;
}

const unifiedRows = computed<UnifiedModelRow[]>(() => {
  const marginByModelId = new Map<string, AggregatedMargin>();
  const orphanMargins: Array<Record<string, any>> = [];

  for (const mg of props.margins) {
    if (mg.modelId) {
      const mid = String(mg.modelId);
      const existing = marginByModelId.get(mid);
      const credits = BigInt(String(mg.creditsChargedMilli ?? "0"));
      if (existing) {
        existing.requests += Number(mg.requests ?? 0);
        existing.creditsChargedMilli += credits;
        existing.costNanos += Number(mg.costNanos ?? 0);
        existing.marginNanos += Number(mg.marginNanos ?? 0);
      } else {
        marginByModelId.set(mid, {
          provider: mg.provider,
          model: mg.model,
          requests: Number(mg.requests ?? 0),
          creditsChargedMilli: credits,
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

    rows.push({
      key: `pm-${mid}`,
      modelId: mid || null,
      provider: String(aiModel?.provider ?? mg?.provider ?? "—"),
      model: String(aiModel?.model ?? mg?.model ?? mid),
      variant: aiModel?.variant ? String(aiModel.variant) : null,
      globalStatus: aiModel?.status ? String(aiModel.status) : null,
      assigned: true,
      isActive: Boolean(pm.isActive),
      productModel: pm,
      requests: mg?.requests ?? 0,
      creditsChargedMilli: (mg?.creditsChargedMilli ?? 0n).toString(),
      costNanos: mg?.costNanos ?? 0,
      marginNanos: mg?.marginNanos ?? 0,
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
      requests: mg.requests,
      creditsChargedMilli: mg.creditsChargedMilli.toString(),
      costNanos: mg.costNanos,
      marginNanos: mg.marginNanos,
    });
  }

  for (let i = 0; i < orphanMargins.length; i++) {
    const mg = orphanMargins[i]!;
    rows.push({
      key: `mg-orphan-${i}`,
      modelId: null,
      provider: String(mg.provider ?? "—"),
      model: String(mg.model ?? "—"),
      variant: null,
      globalStatus: null,
      assigned: false,
      isActive: false,
      requests: Number(mg.requests ?? 0),
      creditsChargedMilli: String(mg.creditsChargedMilli ?? "0"),
      costNanos: Number(mg.costNanos ?? 0),
      marginNanos: Number(mg.marginNanos ?? 0),
    });
  }

  return rows;
});

function formatUsdFromNanos(nanos: number): string {
  return `$${(nanos / 1_000_000_000).toFixed(4)}`;
}

function formatTiersSummary(tiers: unknown): string {
  if (!Array.isArray(tiers) || tiers.length === 0) return "—";
  return tiers
    .map((tier: Record<string, any>) => {
      if (typeof tier.multiplierBps === "number") {
        const mult = +(tier.multiplierBps / 10000).toFixed(2);
        return `×${mult}`;
      }
      const mult = tier.multiplier ?? tier.rate ?? "";
      return mult !== "" ? `×${mult}` : JSON.stringify(tier);
    })
    .join(", ");
}

// ProductAiModel modal state
const isModelModalOpen = ref(false);
const modelModalMode = ref<"create" | "edit">("create");
const selectedProductModel = ref<Record<string, any>>({});

function openAssignModelModal() {
  selectedProductModel.value = { productId: props.productId };
  modelModalMode.value = "create";
  isModelModalOpen.value = true;
}

function openEditModelModal(pm: Record<string, any>) {
  selectedProductModel.value = { ...pm };
  modelModalMode.value = "edit";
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

// Markup modal state
const isMarkupModalOpen = ref(false);
const markupModalMode = ref<"create" | "edit">("create");
const selectedMarkup = ref<Record<string, any>>({});

function openCreateMarkupModal() {
  selectedMarkup.value = { productId: props.productId };
  markupModalMode.value = "create";
  isMarkupModalOpen.value = true;
}

function openEditMarkupModal(markup: Record<string, any>) {
  selectedMarkup.value = { ...markup };
  markupModalMode.value = "edit";
  isMarkupModalOpen.value = true;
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
            color="primary"
            size="xs"
            icon="i-lucide-plus"
            @click="openAssignModelModal"
          >
            {{ t("admin.productDetail.aiEconomy.assignRoute") }}
          </UButton>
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
              {{ t("admin.fields.tiers") }}:
              <span class="font-mono text-default">
                {{ formatTiersSummary(activeMarkup.tiers) }}
              </span>
            </span>
            <span v-if="activeMarkup.minChargeMilli" class="text-xs text-muted">
              · {{ t("admin.fields.minChargeMilli") }}:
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
          class="flex flex-wrap items-center justify-between gap-2 text-xs py-1 px-2 rounded bg-default/60"
        >
          <div class="flex flex-wrap items-center gap-2">
            <UBadge
              :color="mk.publishedAt ? 'success' : 'warning'"
              variant="subtle"
              size="xs"
            >
              v{{ mk.version }}
            </UBadge>
            <span class="font-mono">{{ formatTiersSummary(mk.tiers) }}</span>
            <span v-if="mk.minChargeMilli" class="text-muted">
              min: {{ formatCredits(String(mk.minChargeMilli), locale) }}
            </span>
            <span v-if="mk.effectiveFrom" class="text-muted">
              <AppDateTime :value="String(mk.effectiveFrom)" />
            </span>
          </div>
          <div class="flex items-center gap-1">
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
          </div>
        </div>
      </div>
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
              <div class="flex flex-col">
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
                <span v-if="row.variant" class="text-xs text-muted font-mono">
                  {{ row.variant }}
                </span>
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
                  {{ t(`admin.enums.aiModelStatus.${row.globalStatus}`) }}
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
              {{ formatUsdFromNanos(row.costNanos) }}
            </td>
            <td
              class="py-2.5 px-4 text-right font-mono text-xs font-medium"
              :class="
                row.marginNanos > 0
                  ? 'text-success'
                  : row.marginNanos < 0
                    ? 'text-error'
                    : 'text-muted'
              "
            >
              {{ formatUsdFromNanos(row.marginNanos) }}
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
                <UButton
                  color="error"
                  variant="ghost"
                  size="xs"
                  icon="i-lucide-trash-2"
                  :aria-label="t('common.delete')"
                  @click="openDeleteModelConfirm(row.productModel)"
                />
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </UCard>

  <!-- Assign / Edit Product AI Model Modal -->
  <AdminEntityModal
    v-model:open="isModelModalOpen"
    action="productAiModel"
    :mode="modelModalMode"
    :initial-data="selectedProductModel"
    :locked-fields="['productId']"
    :scope="scope"
  />

  <!-- Create / Edit Markup Modal -->
  <AdminEntityModal
    v-model:open="isMarkupModalOpen"
    action="markup"
    :mode="markupModalMode"
    :initial-data="selectedMarkup"
    :locked-fields="['productId']"
    :scope="scope"
  />

  <!-- Delete Product AI Model Confirmation -->
  <UModal
    v-model:open="isDeleteModelOpen"
    :title="t('admin.modal.deleteTitle')"
  >
    <template #body>
      <p class="text-sm text-muted">
        {{ t("admin.modal.deleteConfirm") }}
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
    :title="t('admin.modal.deleteTitle')"
  >
    <template #body>
      <p class="text-sm text-muted">
        {{ t("admin.modal.deleteConfirm") }}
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
