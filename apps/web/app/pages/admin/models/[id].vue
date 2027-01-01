<script setup lang="ts">
import { getAiProviderCostMode } from "@billing/contracts";
import type { DropdownMenuItem } from "@nuxt/ui";
import {
  parseModelPriceItems,
  getAssignedProductsForModel,
  getActivePriceVersion,
  getPriceVersionStatus,
  formatProductModelRequires,
  type ModelPriceItem,
  type ModelPriceStatus,
} from "~/utils/model-helpers";
import type { EditableModelPriceVersion } from "~/components/admin/AdminModelPriceModal.vue";

definePageMeta({ layout: "admin" });

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const admin = useAdminStore();

const modelId = computed(() => String(route.params.id || ""));

const aiModel = computed(() => {
  const list = admin.catalog.aiModels as Array<Record<string, any>> | undefined;
  return list?.find((m) => m.id === modelId.value) ?? null;
});

const isProviderCostMode = computed(() =>
  aiModel.value
    ? getAiProviderCostMode(String(aiModel.value.provider ?? "")) ===
      "provider_cost"
    : false,
);

const modelSwitchItems = computed(() => {
  const list = admin.catalog.aiModels as Array<Record<string, any>> | undefined;
  return (list ?? []).map((m) => ({
    label:
      m.variant && m.variant !== "standard"
        ? `${m.provider} / ${m.model} [${m.variant}]`
        : `${m.provider} / ${m.model}`,
    value: String(m.id),
  }));
});

function onSelectModel(newId: string) {
  if (newId && newId !== aiModel.value?.id) {
    void router.push(`/admin/models/${newId}`);
  }
}

useHead({
  title: () =>
    aiModel.value
      ? `${aiModel.value.provider} / ${aiModel.value.model}`
      : t("admin.routeDetail.notFound"),
});

const modelPriceVersions = computed(() => {
  if (!aiModel.value?.id) return [];
  const list = (admin.catalog.modelPrices ?? []) as Array<Record<string, any>>;
  return list
    .filter((mp) => mp.modelId === aiModel.value?.id)
    .sort((a, b) => Number(b.version) - Number(a.version));
});

const activePriceVersion = computed(() => {
  return getActivePriceVersion(modelPriceVersions.value);
});

const activePriceDetails = computed(() => {
  if (!activePriceVersion.value) return [];
  return parseModelPriceItems(activePriceVersion.value.items || []).details;
});

const nextPriceVersion = computed(() => {
  if (!modelPriceVersions.value.length) return 1;
  const max = Math.max(
    ...modelPriceVersions.value.map((mp) => Number(mp.version) || 1),
  );
  return max + 1;
});

const allProducts = computed(() => {
  return (admin.catalog.products ?? []) as Array<Record<string, any>>;
});

const assignedProducts = computed(() => {
  if (!aiModel.value?.id) return [];
  const list = (admin.catalog.productAiModels ?? []) as Array<
    Record<string, any>
  >;
  return getAssignedProductsForModel(aiModel.value.id, list, allProducts.value);
});

const activeProductsCount = computed(
  () => assignedProducts.value.filter((p) => p.isActive).length,
);

const isEditModalOpen = ref(false);
const isPriceModalOpen = ref(false);
const isViewPriceOpen = ref(false);
const viewPriceVersion = ref<Record<string, any> | null>(null);
const isAssignProductModalOpen = ref(false);
const isHistoryExpanded = ref(false);
const editingProduct = ref<{
  productId: string;
  name: string;
  code: string;
  isActive: boolean;
  requires?: unknown;
} | null>(null);
const clonePriceItems = ref<ModelPriceItem[] | undefined>(undefined);
const editingPriceVersion = ref<EditableModelPriceVersion | null>(null);

const isPublishingId = ref<string | null>(null);

function openViewPriceModal(pv: Record<string, any>) {
  viewPriceVersion.value = pv;
  isViewPriceOpen.value = true;
}

function openCreatePriceModal() {
  editingPriceVersion.value = null;
  clonePriceItems.value = undefined;
  isPriceModalOpen.value = true;
}

function openEditPriceModal(pv: Record<string, any>) {
  clonePriceItems.value = undefined;
  editingPriceVersion.value = {
    id: String(pv.id),
    version: Number(pv.version) || 1,
    effectiveFrom: String(pv.effectiveFrom || ""),
    items: (pv.items || []) as ModelPriceItem[],
  };
  isPriceModalOpen.value = true;
}

function openClonePriceModal(items: ModelPriceItem[]) {
  editingPriceVersion.value = null;
  clonePriceItems.value = items;
  isPriceModalOpen.value = true;
}

function openAssignProductModal() {
  editingProduct.value = null;
  isAssignProductModalOpen.value = true;
}

function openEditProductModal(ap: {
  productId: string;
  name: string;
  code: string;
  isActive: boolean;
  requires?: unknown;
}) {
  editingProduct.value = ap;
  isAssignProductModalOpen.value = true;
}

function getApprovedByTooltip(approvedBy?: unknown): string | undefined {
  if (!approvedBy) return undefined;
  return t("admin.routes.approvedByTooltip", { id: String(approvedBy) });
}

function getMeterLabel(meter: string, short = false): string {
  const meters = short ? shortPriceMeters : priceMeters;
  return Object.hasOwn(meters, meter)
    ? t(localeKeyFor(meters, meter))
    : t("admin.routes.customMeter", { meter });
}

function getSourceLabel(source?: string): string {
  if (!source) return "—";
  return t(localeKeyFor(priceSources, source));
}

function getStatusBadgeColor(
  status: ModelPriceStatus,
): "success" | "info" | "neutral" | "warning" {
  switch (status) {
    case "active":
      return "success";
    case "scheduled":
      return "info";
    case "draft":
      return "warning";
    case "archived":
    default:
      return "neutral";
  }
}

async function onPublishPrice(versionId: string, effectiveFrom: string) {
  isPublishingId.value = versionId;
  try {
    await admin.executeAction("publish", ["target", "id", "effectiveFrom"], {
      target: "modelPrice",
      id: versionId,
      effectiveFrom: effectiveFrom || new Date().toISOString(),
    });
  } finally {
    isPublishingId.value = null;
  }
}

// Confirmations for destructive actions
const pendingRemoveProduct = ref<{ productId: string; name: string } | null>(
  null,
);
const isRemoveProductConfirmOpen = computed({
  get: () => Boolean(pendingRemoveProduct.value),
  set: (v) => {
    if (!v) pendingRemoveProduct.value = null;
  },
});
const isRemovingProduct = ref(false);

const pendingDeletePriceVersion = ref<{ id: string; version: number } | null>(
  null,
);
const isDeletePriceConfirmOpen = computed({
  get: () => Boolean(pendingDeletePriceVersion.value),
  set: (v) => {
    if (!v) pendingDeletePriceVersion.value = null;
  },
});
const isDeletingPrice = ref(false);

const isDeleteModelConfirmOpen = ref(false);
const isDeletingModel = ref(false);

function openRemoveProductConfirm(ap: { productId: string; name: string }) {
  pendingRemoveProduct.value = ap;
}

async function confirmRemoveProduct() {
  if (!aiModel.value?.id || !pendingRemoveProduct.value) return;
  isRemovingProduct.value = true;
  try {
    const ok = await admin.deleteEntity("productAiModel", undefined, {
      productId: pendingRemoveProduct.value.productId,
      modelId: aiModel.value.id,
    });
    if (ok) {
      pendingRemoveProduct.value = null;
    }
  } finally {
    isRemovingProduct.value = false;
  }
}

function openDeletePriceConfirm(pv: Record<string, any>) {
  pendingDeletePriceVersion.value = {
    id: String(pv.id),
    version: Number(pv.version) || 1,
  };
}

async function confirmDeletePriceVersion() {
  if (!pendingDeletePriceVersion.value) return;
  isDeletingPrice.value = true;
  try {
    const ok = await admin.deleteEntity(
      "modelPrice",
      pendingDeletePriceVersion.value.id,
    );
    if (ok) {
      pendingDeletePriceVersion.value = null;
    }
  } finally {
    isDeletingPrice.value = false;
  }
}

const isStatusConfirmOpen = ref(false);
const isUpdatingStatus = ref(false);
const nextStatus = computed<"active" | "disabled">(() =>
  aiModel.value?.status === "disabled" ? "active" : "disabled",
);
const canDeleteModel = computed(
  () =>
    modelPriceVersions.value.length === 0 &&
    assignedProducts.value.length === 0,
);
const modelActions = computed<DropdownMenuItem[]>(() => [
  {
    label:
      nextStatus.value === "disabled"
        ? t("admin.routes.deactivateModel")
        : t("admin.routes.activateModel"),
    icon:
      nextStatus.value === "disabled"
        ? "i-lucide-pause-circle"
        : "i-lucide-play-circle",
    onSelect: () => {
      isStatusConfirmOpen.value = true;
    },
  },
  { type: "separator" },
  {
    label: t("common.delete"),
    icon: "i-lucide-trash-2",
    color: "error",
    disabled: !canDeleteModel.value,
    description: canDeleteModel.value
      ? undefined
      : t("admin.routes.deleteModelDisabledHint"),
    onSelect: () => {
      isDeleteModelConfirmOpen.value = true;
    },
  },
]);

async function confirmToggleStatus() {
  if (!aiModel.value?.id) return;
  isUpdatingStatus.value = true;
  try {
    const ok = await admin.updateEntity(
      "aiModel",
      aiModel.value.id,
      ["status"],
      {
        status: nextStatus.value,
      },
    );
    if (ok) isStatusConfirmOpen.value = false;
  } finally {
    isUpdatingStatus.value = false;
  }
}

async function confirmDeleteModel() {
  if (!aiModel.value?.id) return;
  isDeletingModel.value = true;
  try {
    const ok = await admin.deleteEntity("aiModel", aiModel.value.id);
    if (ok) {
      isDeleteModelConfirmOpen.value = false;
      void router.push("/admin/models");
    }
  } finally {
    isDeletingModel.value = false;
  }
}
</script>

<template>
  <div class="space-y-6">
    <!-- Breadcrumbs -->
    <AppBreadcrumb
      back-to="/admin/models"
      :back-label="t('admin.routeDetail.backToRoutes')"
      :current-label="
        aiModel ? `${aiModel.provider} / ${aiModel.model}` : modelId
      "
      :current-value="aiModel?.id ?? modelId"
      :switch-items="modelSwitchItems"
      :switch-aria-label="t('admin.routeDetail.switchRoute')"
      @select="onSelectModel"
    />

    <!-- Model not found -->
    <div v-if="!aiModel" class="py-12">
      <AppEmptyState
        :title="t('admin.routeDetail.notFound')"
        :description="t('admin.routeDetail.notFoundDesc')"
        icon="i-lucide-cpu"
      >
        <template #actions>
          <UButton
            to="/admin/models"
            color="primary"
            icon="i-lucide-arrow-left"
          >
            {{ t("admin.routeDetail.backToRoutes") }}
          </UButton>
        </template>
      </AppEmptyState>
    </div>

    <!-- Model Content -->
    <div v-else class="space-y-6">
      <!-- Header Card -->
      <UCard>
        <div
          class="flex flex-col sm:flex-row sm:items-start justify-between gap-4"
        >
          <div class="min-w-0 space-y-2">
            <div class="flex flex-wrap items-center gap-2">
              <UBadge
                color="primary"
                variant="subtle"
                size="sm"
                class="uppercase"
              >
                {{ aiModel.kind }}
              </UBadge>
              <h1 class="text-xl font-bold tracking-tight break-all">
                {{ aiModel.provider }} / {{ aiModel.model }}
              </h1>
              <UBadge color="neutral" variant="outline" size="sm">
                {{ aiModel.variant }}
              </UBadge>
              <UBadge
                v-if="aiModel.status"
                :color="
                  aiModel.status === 'active'
                    ? 'success'
                    : aiModel.status === 'deprecated'
                      ? 'warning'
                      : 'error'
                "
                variant="subtle"
                size="sm"
              >
                {{ t(localeKeyFor(aiModelStatuses, aiModel.status)) }}
              </UBadge>
            </div>

            <div
              v-if="
                aiModel.displayName ||
                aiModel.contextWindowTokens ||
                aiModel.maxOutputTokens ||
                aiModel.canUseImages ||
                aiModel.canUseAudio ||
                aiModel.canUseVideo ||
                aiModel.canUsePdf ||
                aiModel.canUseTools ||
                aiModel.supportsReasoning ||
                aiModel.supportsStructuredOutput ||
                aiModel.supportsWebSearch ||
                aiModel.supportsDiarization
              "
              class="flex flex-wrap items-center gap-2 text-xs text-muted"
            >
              <span
                v-if="aiModel.displayName"
                class="font-medium text-highlighted"
              >
                {{ aiModel.displayName }}
              </span>
              <span v-if="aiModel.contextWindowTokens" class="font-mono">
                {{ t("admin.fields.contextWindowTokens") }}:
                {{ aiModel.contextWindowTokens }}
              </span>
              <span v-if="aiModel.maxOutputTokens" class="font-mono">
                {{ t("admin.fields.maxOutputTokens") }}:
                {{ aiModel.maxOutputTokens }}
              </span>
              <UBadge
                v-if="aiModel.canUseImages"
                color="neutral"
                variant="subtle"
                size="xs"
              >
                {{ t("admin.routes.capImages") }}
              </UBadge>
              <UBadge
                v-if="aiModel.canUseAudio"
                color="neutral"
                variant="subtle"
                size="xs"
              >
                {{ t("admin.routes.capAudio") }}
              </UBadge>
              <UBadge
                v-if="aiModel.canUseVideo"
                color="neutral"
                variant="subtle"
                size="xs"
              >
                {{ t("admin.routes.capVideo") }}
              </UBadge>
              <UBadge
                v-if="aiModel.canUsePdf"
                color="neutral"
                variant="subtle"
                size="xs"
              >
                {{ t("admin.routes.capPdf") }}
              </UBadge>
              <UBadge
                v-if="aiModel.canUseTools"
                color="neutral"
                variant="subtle"
                size="xs"
              >
                {{ t("admin.routes.capTools") }}
              </UBadge>
              <UBadge
                v-if="aiModel.supportsReasoning"
                color="neutral"
                variant="subtle"
                size="xs"
              >
                {{ t("admin.routes.capReasoning") }}
              </UBadge>
              <UBadge
                v-if="aiModel.supportsStructuredOutput"
                color="neutral"
                variant="subtle"
                size="xs"
              >
                {{ t("admin.routes.capStructuredOutput") }}
              </UBadge>
              <UBadge
                v-if="aiModel.supportsWebSearch"
                color="neutral"
                variant="subtle"
                size="xs"
              >
                {{ t("admin.routes.capWebSearch") }}
              </UBadge>
              <UBadge
                v-if="aiModel.supportsDiarization"
                color="neutral"
                variant="subtle"
                size="xs"
              >
                {{ t("admin.routes.capDiarization") }}
              </UBadge>
            </div>

            <div class="flex flex-col gap-1 text-xs text-muted">
              <div class="flex items-center gap-1.5 font-mono">
                <span>ID:</span>
                <AppCopyValue :value="String(aiModel.id)" />
              </div>
              <div
                v-if="aiModel.createdAt"
                class="flex items-center gap-1 whitespace-nowrap"
              >
                <span>{{ t("admin.fields.createdAt") }}:</span>
                <AppDateTime :value="String(aiModel.createdAt)" />
              </div>
            </div>

            <!-- Quick model status summary -->
            <div class="flex flex-wrap items-center gap-2 pt-1">
              <UBadge
                v-if="isProviderCostMode"
                color="info"
                variant="outline"
                size="sm"
                icon="i-lucide-receipt"
              >
                {{ t("admin.routes.providerCostBadge") }}
              </UBadge>

              <UBadge
                v-if="!activePriceVersion"
                color="warning"
                variant="subtle"
                size="sm"
                icon="i-lucide-alert-triangle"
              >
                {{ t("admin.routes.noActiveRate") }}
              </UBadge>

              <UBadge
                :color="activeProductsCount > 0 ? 'neutral' : 'warning'"
                variant="outline"
                size="sm"
                icon="i-lucide-package"
              >
                {{
                  t("admin.routes.activeProductsCount", {
                    count: activeProductsCount,
                  })
                }}
              </UBadge>
            </div>
          </div>

          <div class="flex items-center gap-2 shrink-0">
            <UButton
              color="neutral"
              variant="outline"
              size="sm"
              icon="i-lucide-pencil"
              class="whitespace-nowrap shrink-0"
              @click="isEditModalOpen = true"
            >
              {{ t("common.edit") }}
            </UButton>
            <UDropdownMenu :items="modelActions" :content="{ align: 'end' }">
              <UButton
                color="neutral"
                variant="ghost"
                size="sm"
                icon="i-lucide-ellipsis-vertical"
                :aria-label="t('admin.moreActions')"
              />
            </UDropdownMenu>
          </div>
        </div>
      </UCard>

      <!-- Section: Active Cost Rate (Действующий тариф) -->
      <UCard>
        <template #header>
          <div class="flex items-center justify-between gap-4">
            <div class="min-w-0">
              <div class="flex flex-wrap items-center gap-2">
                <h2 class="font-semibold text-base">
                  {{ t("admin.routes.activeRate") }}
                </h2>
                <UBadge
                  v-if="activePriceVersion"
                  color="success"
                  variant="subtle"
                  size="sm"
                >
                  v{{ activePriceVersion.version }}
                </UBadge>
                <UBadge
                  v-if="activePriceVersion?.source"
                  color="neutral"
                  variant="outline"
                  size="xs"
                >
                  {{ getSourceLabel(String(activePriceVersion.source)) }}
                </UBadge>
              </div>
              <p
                v-if="activePriceVersion"
                class="text-xs text-muted mt-0.5"
                :title="getApprovedByTooltip(activePriceVersion.approvedBy)"
              >
                {{ t("admin.routes.effectiveFrom") }}:
                <AppDateTime
                  :value="String(activePriceVersion.effectiveFrom)"
                />
              </p>
              <p v-else class="text-xs text-muted mt-0.5">
                {{ t("admin.routes.noPricesConfigured") }}
              </p>
            </div>
            <div class="flex items-center gap-2 shrink-0">
              <UButton
                v-if="activePriceVersion"
                color="neutral"
                variant="outline"
                size="xs"
                icon="i-lucide-eye"
                class="whitespace-nowrap"
                @click="openViewPriceModal(activePriceVersion)"
              >
                {{ t("admin.routes.viewPriceVersion") }}
              </UButton>
              <UButton
                color="primary"
                size="xs"
                icon="i-lucide-plus"
                class="whitespace-nowrap"
                @click="openCreatePriceModal"
              >
                {{ t("admin.routes.addPriceVersion") }}
              </UButton>
            </div>
          </div>
        </template>

        <div
          v-if="activePriceVersion"
          class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5"
        >
          <div
            v-for="(item, idx) in activePriceDetails"
            :key="idx"
            class="rounded-lg border border-default bg-muted/15 px-3 py-2.5 flex flex-col gap-1"
          >
            <div class="flex items-center justify-between gap-2">
              <span class="text-xs text-muted font-medium">
                {{ getMeterLabel(item.meter) }}
              </span>
              <div class="flex items-center gap-1">
                <UBadge
                  v-if="item.tierLabel"
                  color="info"
                  variant="subtle"
                  size="xs"
                >
                  {{ item.tierLabel }}
                </UBadge>
                <UBadge
                  v-if="item.minBillableUnits"
                  color="neutral"
                  variant="outline"
                  size="xs"
                >
                  {{
                    t("admin.routes.minBillable", {
                      units: item.minBillableUnits,
                    })
                  }}
                </UBadge>
              </div>
            </div>
            <div class="font-mono text-sm font-semibold">
              {{ item.formatted }}
            </div>
          </div>
        </div>
        <div v-else class="text-sm text-muted py-2">
          {{ t("admin.routes.noActiveRate") }}
        </div>
      </UCard>

      <!-- Section: Price Version History (История версий) -->
      <UCard :ui="{ body: isHistoryExpanded ? 'p-0' : 'hidden' }">
        <template #header>
          <button
            type="button"
            class="w-full flex items-center justify-between gap-4 text-left cursor-pointer"
            @click="isHistoryExpanded = !isHistoryExpanded"
          >
            <div class="min-w-0">
              <div class="flex items-center gap-2">
                <h2 class="font-semibold text-base">
                  {{ t("admin.routeDetail.prices") }}
                </h2>
                <UBadge color="neutral" variant="subtle" size="xs">
                  {{ modelPriceVersions.length }}
                </UBadge>
              </div>
              <p class="text-xs text-muted">
                {{ t("admin.routes.costRateSectionDesc") }}
              </p>
            </div>
            <UIcon
              :name="
                isHistoryExpanded
                  ? 'i-lucide-chevron-up'
                  : 'i-lucide-chevron-down'
              "
              class="size-5 text-muted shrink-0"
            />
          </button>
        </template>

        <!-- Versions Table -->
        <div class="overflow-x-auto">
          <table class="w-full text-left text-sm">
            <thead class="bg-muted/40 text-muted font-medium text-xs">
              <tr>
                <th class="px-4 py-3 whitespace-nowrap">
                  {{ t("admin.fields.version") }}
                </th>
                <th class="px-4 py-3 whitespace-nowrap">
                  {{ t("admin.fields.effectiveFrom") }}
                </th>
                <th class="px-4 py-3 whitespace-nowrap">
                  {{ t("admin.routes.rateItems") }}
                </th>
                <th class="px-4 py-3 whitespace-nowrap">
                  <span class="inline-flex items-center gap-1">
                    {{ t("admin.fields.source") }}
                    <AppInfoTooltip
                      :text="t('admin.routes.priceSourceHelp')"
                      wide
                    />
                  </span>
                </th>
                <th class="w-px px-4 py-3 text-right whitespace-nowrap" />
              </tr>
            </thead>
            <tbody class="divide-y divide-default">
              <tr v-if="modelPriceVersions.length === 0">
                <td
                  colspan="5"
                  class="px-4 py-8 text-center text-muted text-sm"
                >
                  {{ t("admin.routes.noPricesConfigured") }}
                </td>
              </tr>
              <tr
                v-for="pv in modelPriceVersions"
                :key="pv.id"
                class="hover:bg-muted/20 transition-colors"
              >
                <!-- Version & Status -->
                <td class="px-4 py-3 whitespace-nowrap">
                  <div class="flex items-center gap-2">
                    <button
                      type="button"
                      class="font-mono font-bold text-xs hover:text-primary hover:underline cursor-pointer"
                      @click="openViewPriceModal(pv)"
                    >
                      v{{ pv.version }}
                    </button>
                    <UBadge
                      :color="
                        getStatusBadgeColor(
                          getPriceVersionStatus(pv, activePriceVersion?.id),
                        )
                      "
                      variant="subtle"
                      size="xs"
                    >
                      {{
                        t(
                          localeKeyFor(
                            priceStatuses,
                            getPriceVersionStatus(pv, activePriceVersion?.id),
                          ),
                        )
                      }}
                    </UBadge>
                  </div>
                </td>

                <!-- Effective From -->
                <td
                  class="px-4 py-3 text-xs whitespace-nowrap"
                  :title="getApprovedByTooltip(pv.approvedBy)"
                >
                  <AppDateTime :value="String(pv.effectiveFrom)" />
                </td>

                <!-- Rate Items -->
                <td class="px-4 py-3">
                  <div class="flex flex-wrap gap-1.5 text-xs">
                    <span
                      v-for="(item, idx) in parseModelPriceItems(pv.items || [])
                        .details"
                      :key="idx"
                      class="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-default bg-muted/15"
                    >
                      <span class="text-muted"
                        >{{ getMeterLabel(item.meter, true) }}:</span
                      >
                      <span class="font-mono font-medium">{{
                        item.formatted
                      }}</span>
                      <span
                        v-if="item.tierLabel"
                        class="text-[11px] text-primary"
                      >
                        ({{ item.tierLabel }})
                      </span>
                    </span>
                  </div>
                </td>

                <!-- Source -->
                <td class="px-4 py-3 text-xs text-muted whitespace-nowrap">
                  {{
                    getSourceLabel(pv.source ? String(pv.source) : undefined)
                  }}
                </td>

                <!-- Actions -->
                <td class="px-4 py-3 text-right whitespace-nowrap">
                  <div class="flex items-center justify-end gap-1.5">
                    <UButton
                      color="neutral"
                      variant="ghost"
                      size="xs"
                      icon="i-lucide-eye"
                      :title="t('admin.routes.viewPriceVersion')"
                      @click="openViewPriceModal(pv)"
                    />
                    <UButton
                      v-if="!pv.publishedAt"
                      color="neutral"
                      variant="ghost"
                      size="xs"
                      icon="i-lucide-pencil"
                      :title="t('common.edit')"
                      @click="openEditPriceModal(pv)"
                    />
                    <UButton
                      v-if="!pv.publishedAt"
                      color="primary"
                      variant="subtle"
                      size="xs"
                      icon="i-lucide-check-circle"
                      :loading="isPublishingId === pv.id"
                      @click="onPublishPrice(pv.id, pv.effectiveFrom)"
                    >
                      {{ t("admin.routes.publishNow") }}
                    </UButton>
                    <UButton
                      v-if="pv.publishedAt"
                      color="neutral"
                      variant="ghost"
                      size="xs"
                      icon="i-lucide-copy-plus"
                      :title="t('admin.routes.cloneVersion')"
                      @click="openClonePriceModal(pv.items || [])"
                    />
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </UCard>

      <!-- Section: Assigned Products (Назначение продуктам) -->
      <UCard :ui="{ body: 'p-0' }">
        <template #header>
          <div class="flex items-center justify-between gap-4">
            <div class="min-w-0">
              <h2 class="font-semibold text-base">
                {{ t("admin.routeDetail.products") }}
              </h2>
              <p class="text-xs text-muted">
                {{ t("admin.routes.productsSectionDesc") }}
              </p>
            </div>
            <UButton
              color="primary"
              size="xs"
              icon="i-lucide-plus"
              class="whitespace-nowrap shrink-0"
              @click="openAssignProductModal"
            >
              {{ t("admin.routes.assignProduct") }}
            </UButton>
          </div>
        </template>

        <div class="overflow-x-auto">
          <table class="w-full text-left text-sm">
            <thead class="bg-muted/40 text-muted font-medium text-xs">
              <tr>
                <th class="px-4 py-3 whitespace-nowrap">
                  {{ t("admin.fields.productId") }}
                </th>
                <th class="px-4 py-3 whitespace-nowrap">
                  {{ t("admin.fields.requires") }}
                </th>
                <th class="px-4 py-3 whitespace-nowrap">
                  {{ t("admin.fields.isActive") }}
                </th>
                <th class="w-px px-4 py-3 text-right whitespace-nowrap" />
              </tr>
            </thead>
            <tbody class="divide-y divide-default">
              <tr v-if="assignedProducts.length === 0">
                <td
                  colspan="4"
                  class="px-4 py-8 text-center text-muted text-sm"
                >
                  {{ t("admin.routes.noProductsAssigned") }}
                </td>
              </tr>
              <tr
                v-for="ap in assignedProducts"
                :key="ap.productId"
                class="hover:bg-muted/20 transition-colors"
              >
                <!-- Product name -->
                <td class="px-4 py-3">
                  <NuxtLink
                    :to="`/admin/products/${ap.productId}`"
                    class="font-semibold text-primary hover:underline inline-flex items-center gap-1.5 font-sans"
                  >
                    <UIcon name="i-lucide-package" class="size-4 text-muted" />
                    <span>{{ ap.name }}</span>
                    <span class="text-xs text-muted font-mono"
                      >({{ ap.code }})</span
                    >
                  </NuxtLink>
                </td>

                <!-- Access requirements -->
                <td class="px-4 py-3">
                  <div
                    v-if="formatProductModelRequires(ap.requires).length > 0"
                    class="flex flex-wrap gap-1"
                  >
                    <UBadge
                      v-for="req in formatProductModelRequires(ap.requires)"
                      :key="req.key"
                      color="neutral"
                      variant="subtle"
                      size="xs"
                      class="font-mono"
                    >
                      {{ req.key }}: {{ req.value }}
                    </UBadge>
                  </div>
                  <span v-else class="text-xs text-muted">
                    {{ t("admin.routes.noRequirements") }}
                  </span>
                </td>

                <!-- Status badge -->
                <td class="px-4 py-3">
                  <UBadge
                    :color="ap.isActive ? 'success' : 'neutral'"
                    variant="subtle"
                    size="xs"
                  >
                    {{
                      ap.isActive
                        ? t("admin.enums.active")
                        : t("admin.enums.disabled")
                    }}
                  </UBadge>
                </td>

                <!-- Actions -->
                <td class="px-4 py-3 text-right whitespace-nowrap">
                  <div class="flex items-center justify-end gap-1">
                    <UButton
                      color="neutral"
                      variant="ghost"
                      size="xs"
                      icon="i-lucide-pencil"
                      :title="t('common.edit')"
                      @click="openEditProductModal(ap)"
                    />
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </UCard>

      <!-- View Price Version Modal -->
      <AppModal
        v-model:open="isViewPriceOpen"
        :title="
          t('admin.routes.viewPriceVersionTitle', {
            version: viewPriceVersion?.version ?? '',
          })
        "
        size="lg"
      >
        <div v-if="viewPriceVersion" class="space-y-4">
          <div class="flex flex-wrap items-center gap-2">
            <UBadge
              :color="
                getStatusBadgeColor(
                  getPriceVersionStatus(
                    viewPriceVersion,
                    activePriceVersion?.id,
                  ),
                )
              "
              variant="subtle"
              size="sm"
            >
              {{
                t(
                  localeKeyFor(
                    priceStatuses,
                    getPriceVersionStatus(
                      viewPriceVersion,
                      activePriceVersion?.id,
                    ),
                  ),
                )
              }}
            </UBadge>
            <UBadge
              v-if="viewPriceVersion.source"
              color="neutral"
              variant="outline"
              size="sm"
            >
              {{ getSourceLabel(String(viewPriceVersion.source)) }}
            </UBadge>
            <span class="text-xs text-muted font-mono ml-auto">
              ID: <AppCopyValue :value="String(viewPriceVersion.id)" />
            </span>
          </div>

          <div
            class="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-lg border border-default bg-muted/10 p-3 text-xs"
          >
            <div>
              <span class="text-muted">
                {{ t("admin.routes.effectiveFrom") }}:
              </span>
              <div class="font-medium mt-0.5">
                <AppDateTime
                  v-if="viewPriceVersion.effectiveFrom"
                  :value="String(viewPriceVersion.effectiveFrom)"
                />
                <span v-else>—</span>
              </div>
            </div>
            <div v-if="viewPriceVersion.publishedAt">
              <span class="text-muted">
                {{ t("admin.fields.publishedAt") }}:
              </span>
              <div class="font-medium mt-0.5">
                <AppDateTime :value="String(viewPriceVersion.publishedAt)" />
              </div>
            </div>
            <div v-if="viewPriceVersion.createdAt">
              <span class="text-muted">
                {{ t("admin.fields.createdAt") }}:
              </span>
              <div class="font-medium mt-0.5">
                <AppDateTime :value="String(viewPriceVersion.createdAt)" />
              </div>
            </div>
            <div v-if="viewPriceVersion.approvedBy">
              <span class="text-muted">
                {{ t("admin.routes.approvedBy") }}:
              </span>
              <div class="font-mono mt-0.5">
                <AppCopyValue :value="String(viewPriceVersion.approvedBy)" />
              </div>
            </div>
          </div>

          <!-- Rate Items -->
          <div class="rounded-lg border border-default p-3 space-y-2.5">
            <div class="text-xs font-medium text-muted">
              {{ t("admin.routes.rateItems") }}
            </div>
            <div
              v-if="
                parseModelPriceItems(viewPriceVersion.items || []).details
                  .length > 0
              "
              class="space-y-2"
            >
              <div
                v-for="(item, idx) in parseModelPriceItems(
                  viewPriceVersion.items || [],
                ).details"
                :key="idx"
                class="rounded-md border border-default bg-muted/15 px-3 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
              >
                <div class="min-w-0 space-y-0.5">
                  <div class="flex flex-wrap items-center gap-1.5">
                    <span class="text-xs font-medium">
                      {{ getMeterLabel(item.meter) }}
                    </span>
                    <span class="text-[11px] font-mono text-muted">
                      ({{ item.meter }})
                    </span>
                    <UBadge
                      v-if="item.tierLabel"
                      color="info"
                      variant="subtle"
                      size="xs"
                    >
                      {{ item.tierLabel }}
                    </UBadge>
                    <UBadge
                      v-if="item.minBillableUnits"
                      color="neutral"
                      variant="outline"
                      size="xs"
                    >
                      {{
                        t("admin.routes.minBillable", {
                          units: item.minBillableUnits,
                        })
                      }}
                    </UBadge>
                  </div>
                  <div
                    v-if="item.unitNanos !== undefined"
                    class="text-[11px] font-mono text-muted"
                  >
                    {{
                      t("admin.routes.rawRate", {
                        nanos: item.unitNanos,
                        per: item.per ?? "1",
                      })
                    }}
                  </div>
                </div>
                <div class="font-mono text-sm font-semibold whitespace-nowrap">
                  {{ item.formatted }}
                </div>
              </div>
            </div>
            <div v-else class="text-xs text-muted">
              {{ t("common.noData") }}
            </div>
          </div>
        </div>

        <template #footer>
          <div class="flex items-center justify-end gap-2 w-full">
            <UButton
              v-if="viewPriceVersion && !viewPriceVersion.publishedAt"
              color="neutral"
              variant="outline"
              icon="i-lucide-pencil"
              @click="
                isViewPriceOpen = false;
                openEditPriceModal(viewPriceVersion);
              "
            >
              {{ t("common.edit") }}
            </UButton>
            <UButton
              v-if="viewPriceVersion && !viewPriceVersion.publishedAt"
              color="primary"
              variant="subtle"
              icon="i-lucide-check-circle"
              :loading="isPublishingId === viewPriceVersion.id"
              @click="
                isViewPriceOpen = false;
                onPublishPrice(
                  viewPriceVersion.id,
                  viewPriceVersion.effectiveFrom,
                );
              "
            >
              {{ t("admin.routes.publishNow") }}
            </UButton>
            <UButton
              v-if="viewPriceVersion?.publishedAt"
              color="neutral"
              variant="outline"
              icon="i-lucide-copy-plus"
              @click="
                isViewPriceOpen = false;
                openClonePriceModal(viewPriceVersion.items || []);
              "
            >
              {{ t("admin.routes.cloneVersion") }}
            </UButton>
            <UButton color="primary" @click="isViewPriceOpen = false">
              {{ t("common.close") }}
            </UButton>
          </div>
        </template>
      </AppModal>

      <!-- Edit AI Model Modal -->
      <AdminEntityModal
        v-model:open="isEditModalOpen"
        action="aiModel"
        mode="edit"
        :initial-data="aiModel"
        @success="admin.load()"
      />

      <!-- Create / Edit Price Version Modal -->
      <AdminModelPriceModal
        v-model:open="isPriceModalOpen"
        :model-id="aiModel.id"
        :model-provider="aiModel.provider"
        :model-kind="aiModel.kind"
        :next-version="nextPriceVersion"
        :initial-items="clonePriceItems"
        :edit-version="editingPriceVersion"
        @success="admin.load()"
        @delete="
          editingPriceVersion && openDeletePriceConfirm(editingPriceVersion)
        "
      />

      <!-- Assign / Edit Product Modal -->
      <AdminAssignProductModal
        v-model:open="isAssignProductModalOpen"
        :model-id="aiModel.id"
        :edit-product="editingProduct"
        @success="admin.load()"
        @delete="editingProduct && openRemoveProductConfirm(editingProduct)"
      />

      <AppConfirmModal
        v-model:open="isStatusConfirmOpen"
        :title="
          nextStatus === 'disabled'
            ? t('admin.routes.deactivateModel')
            : t('admin.routes.activateModel')
        "
        :description="
          nextStatus === 'disabled'
            ? t('admin.routes.deactivateModelConfirm', {
                model: `${aiModel.provider}/${aiModel.model}`,
              })
            : t('admin.routes.activateModelConfirm', {
                model: `${aiModel.provider}/${aiModel.model}`,
              })
        "
        :confirm-text="
          nextStatus === 'disabled'
            ? t('admin.routes.deactivateModel')
            : t('admin.routes.activateModel')
        "
        :color="nextStatus === 'disabled' ? 'warning' : 'success'"
        :loading="isUpdatingStatus"
        @confirm="confirmToggleStatus"
      />

      <!-- Delete AI Model Confirmation -->
      <AppConfirmModal
        v-model:open="isDeleteModelConfirmOpen"
        :title="t('admin.routes.deleteModelTitle')"
        :description="
          t('admin.routes.deleteModelConfirm', {
            model: `${aiModel.provider} / ${aiModel.model}`,
          })
        "
        :confirm-text="t('common.delete')"
        color="error"
        :loading="isDeletingModel"
        @confirm="confirmDeleteModel"
      />

      <!-- Delete Price Version Confirmation -->
      <AppConfirmModal
        v-model:open="isDeletePriceConfirmOpen"
        :title="t('admin.routes.deletePriceVersionTitle')"
        :description="
          t('admin.routes.deletePriceVersionConfirm', {
            version: pendingDeletePriceVersion?.version ?? '',
          })
        "
        :confirm-text="t('common.delete')"
        color="error"
        :loading="isDeletingPrice"
        @confirm="confirmDeletePriceVersion"
      />

      <!-- Remove Product Confirmation -->
      <AppConfirmModal
        v-model:open="isRemoveProductConfirmOpen"
        :title="t('admin.routes.removeProductTitle')"
        :description="
          t('admin.routes.removeProductConfirm', {
            name: pendingRemoveProduct?.name ?? '',
          })
        "
        :confirm-text="t('common.delete')"
        color="error"
        :loading="isRemovingProduct"
        @confirm="confirmRemoveProduct"
      />
    </div>
  </div>
</template>
