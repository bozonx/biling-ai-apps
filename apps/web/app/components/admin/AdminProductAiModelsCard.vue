<script setup lang="ts">
import type { AdminFieldScope } from "~/utils/admin-field-config";
import { formatCredits } from "~/utils/credits";
import { formatMarkupTierSummary } from "~/utils/markup-helpers";
import {
  buildUnassignedCatalogModels,
  computeProductRelevantProviders,
} from "~/utils/model-helpers";

const props = defineProps<{
  productId: string;
  productModels: Array<Record<string, any>>;
  markups: Array<Record<string, any>>;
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

const configuredModels = computed(() =>
  props.productModels.map((assignment) => {
    const modelId = String(assignment.modelId);
    const model = modelsById.value.get(modelId);
    return {
      assignment,
      modelId,
      provider: model?.provider,
      model: model?.model ?? modelId,
      variant: model?.variant,
      globalStatus: model?.status,
      hasPublishedPrice: publishedPriceModelIds.value.has(modelId),
    };
  }),
);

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
const canDeleteSelectedModel = computed(
  () =>
    !(admin.catalog.margin ?? []).some((row) => {
      const usage = row as {
        productId?: string;
        modelId?: string;
        requests?: number;
      };
      return (
        usage.productId === props.productId &&
        usage.modelId === selectedProductModel.value.modelId &&
        Number(usage.requests) > 0
      );
    }),
);
const isAssignModelsModalOpen = ref(false);

function openAssignModelModal() {
  isAssignModelsModalOpen.value = true;
}

function openEditModelModal(pm: Record<string, any>) {
  selectedProductModel.value = { ...pm };
  isModelModalOpen.value = true;
}

function onDeleteFromModelModal() {
  isModelModalOpen.value = false;
  openDeleteModelConfirm(selectedProductModel.value);
}

// Delete productAiModel confirmation
const modelToDelete = ref<Record<string, any> | null>(null);
const isDeleteModelOpen = ref(false);
const isDeletingModel = ref(false);
const modelDeleteError = ref("");

function openDeleteModelConfirm(pm: Record<string, any>) {
  modelDeleteError.value = "";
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
    } else {
      modelDeleteError.value = admin.error ? t(admin.error) : t("admin.failed");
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
            {{ configuredModels.length }}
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
            v-if="admin.can('analytics:read')"
            :to="`/admin/products/${productId}/analytics#model-margins`"
            color="neutral"
            variant="ghost"
            size="xs"
            trailing-icon="i-lucide-arrow-right"
          >
            {{ t("admin.productDetail.aiEconomy.viewMargins") }}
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
              <UBadge
                v-if="newRelevantModelsCount > 0"
                color="neutral"
                variant="solid"
                size="xs"
              >
                {{
                  t("admin.productDetail.aiEconomy.newAvailableBadge", {
                    count: newRelevantModelsCount,
                  })
                }}
              </UBadge>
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
              {{
                t("admin.productDetail.aiEconomy.markupModal.minChargeCredits")
              }}
              {{ formatCredits(String(mk.minChargeMilli), locale) }}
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

    <div v-if="configuredModels.length === 0" class="py-10 px-4 text-center">
      <p class="text-sm text-muted">
        {{ t("admin.productDetail.aiEconomy.emptyRoutes") }}
      </p>
    </div>

    <div v-else class="overflow-x-auto">
      <table class="w-full text-sm">
        <thead>
          <tr class="border-b border-default text-left text-xs text-muted">
            <th class="py-2.5 px-4 font-medium">
              {{ t("admin.fields.model") }}
            </th>
            <th class="py-2.5 px-4 font-medium">
              {{ t("admin.fields.provider") }}
            </th>
            <th class="py-2.5 px-4 font-medium">
              {{ t("admin.fields.status") }}
            </th>
            <th class="py-2.5 px-4 font-medium">
              {{ t("admin.fields.requires") }}
            </th>
            <th class="py-2.5 px-4 font-medium">
              {{ t("admin.fields.price") }}
            </th>
            <th class="py-2.5 px-4 font-medium text-right">
              {{ t("admin.actionsColumn") }}
            </th>
          </tr>
        </thead>
        <tbody class="divide-y divide-default">
          <tr v-for="row in configuredModels" :key="row.modelId">
            <td class="py-2.5 px-4">
              <NuxtLink
                :to="`/admin/models/${row.modelId}`"
                class="font-medium text-primary hover:underline"
              >
                {{ row.model }}
              </NuxtLink>
              <div v-if="row.variant" class="text-xs text-muted font-mono">
                {{ row.variant }}
              </div>
            </td>
            <td class="py-2.5 px-4">{{ row.provider ?? "—" }}</td>
            <td class="py-2.5 px-4">
              <div class="flex flex-wrap items-center gap-1">
                <UBadge
                  :color="row.assignment.isActive ? 'success' : 'neutral'"
                  variant="subtle"
                  size="xs"
                >
                  {{
                    row.assignment.isActive
                      ? t("admin.enums.active")
                      : t("admin.enums.disabled")
                  }}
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
            <td class="py-2.5 px-4">
              <AdminRequirementsBadges
                :requires="row.assignment.requires"
                :product-id="productId"
              />
            </td>
            <td class="py-2.5 px-4">
              <UBadge
                :color="row.hasPublishedPrice ? 'success' : 'warning'"
                variant="subtle"
                size="xs"
              >
                {{
                  row.hasPublishedPrice
                    ? t("admin.productDetail.aiEconomy.published")
                    : t("admin.productDetail.aiEconomy.noPublishedPrice")
                }}
              </UBadge>
            </td>
            <td class="py-2.5 px-4 text-right">
              <UButton
                color="neutral"
                variant="ghost"
                size="xs"
                icon="i-lucide-pencil"
                :aria-label="t('common.edit')"
                @click="openEditModelModal(row.assignment)"
              />
            </td>
          </tr>
        </tbody>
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
    :can-delete="canDeleteSelectedModel"
    @delete="onDeleteFromModelModal"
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
      <UAlert
        v-if="modelDeleteError"
        color="error"
        :title="modelDeleteError"
        class="mt-3"
      />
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
</template>
