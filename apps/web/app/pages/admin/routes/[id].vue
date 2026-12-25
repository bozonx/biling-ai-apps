<script setup lang="ts">
import {
  parseRoutePriceItems,
  getAssignedProductsForRoute,
  getActivePriceVersion,
  getPriceVersionStatus,
  formatProductRouteRequires,
  type RoutePriceItem,
  type RoutePriceStatus,
} from "~/utils/route-helpers";

definePageMeta({ layout: "admin" });

const { t, te } = useI18n();
const route = useRoute();
const router = useRouter();
const admin = useAdminStore();

const routeId = computed(() => String(route.params.id || ""));

const modelRoute = computed(() => {
  const list = admin.catalog.routes as Array<Record<string, any>> | undefined;
  return list?.find((r) => r.id === routeId.value) ?? null;
});

const routeSwitchItems = computed(() => {
  const list = admin.catalog.routes as Array<Record<string, any>> | undefined;
  return (list ?? []).map((r) => ({
    label: `${r.provider} / ${r.model}`,
    value: String(r.id),
  }));
});

function onSelectRoute(newId: string) {
  if (newId && newId !== modelRoute.value?.id) {
    void router.push(`/admin/routes/${newId}`);
  }
}

useHead({
  title: () =>
    modelRoute.value
      ? `${modelRoute.value.provider} / ${modelRoute.value.model}`
      : t("admin.routeDetail.notFound"),
});

const routePriceVersions = computed(() => {
  if (!modelRoute.value?.id) return [];
  const list = (admin.catalog.routePrices ?? []) as Array<Record<string, any>>;
  return list
    .filter((rp) => rp.routeId === modelRoute.value?.id)
    .sort((a, b) => Number(b.version) - Number(a.version));
});

const activePriceVersion = computed(() => {
  return getActivePriceVersion(routePriceVersions.value);
});

const activePriceDetails = computed(() => {
  if (!activePriceVersion.value) return [];
  return parseRoutePriceItems(activePriceVersion.value.items || []).details;
});

const nextPriceVersion = computed(() => {
  if (!routePriceVersions.value.length) return 1;
  const max = Math.max(
    ...routePriceVersions.value.map((rp) => Number(rp.version) || 1),
  );
  return max + 1;
});

const allProducts = computed(() => {
  return (admin.catalog.products ?? []) as Array<Record<string, any>>;
});

const assignedProducts = computed(() => {
  if (!modelRoute.value?.id) return [];
  const list = (admin.catalog.productRoutes ?? []) as Array<
    Record<string, any>
  >;
  return getAssignedProductsForRoute(
    modelRoute.value.id,
    list,
    allProducts.value,
  );
});

const activeProductsCount = computed(
  () => assignedProducts.value.filter((p) => p.isActive).length,
);

const isEditModalOpen = ref(false);
const isPriceModalOpen = ref(false);
const isAssignProductModalOpen = ref(false);
const isHistoryExpanded = ref(false);
const editingProduct = ref<{
  productId: string;
  name: string;
  code: string;
  isActive: boolean;
  requires?: unknown;
} | null>(null);
const clonePriceItems = ref<RoutePriceItem[] | undefined>(undefined);

const isPublishingId = ref<string | null>(null);

function openCreatePriceModal() {
  clonePriceItems.value = undefined;
  isPriceModalOpen.value = true;
}

function openClonePriceModal(items: RoutePriceItem[]) {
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
  const key = short
    ? `admin.routes.metersShort.${meter}`
    : `admin.routes.meters.${meter}`;
  return te(key) ? t(key) : meter;
}

function getSourceLabel(source?: string): string {
  if (!source) return "—";
  const key = `admin.routes.priceSource.${source}`;
  return te(key) ? t(key) : source;
}

function getStatusBadgeColor(
  status: RoutePriceStatus,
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
      target: "routePrice",
      id: versionId,
      effectiveFrom: effectiveFrom || new Date().toISOString(),
    });
  } finally {
    isPublishingId.value = null;
  }
}

async function onToggleProductActive(
  productId: string,
  currentActive: boolean,
) {
  if (!modelRoute.value?.id) return;
  await admin.updateEntity(
    "productRoute",
    "",
    ["isActive"],
    { isActive: !currentActive },
    {
      productId,
      routeId: modelRoute.value.id,
    },
  );
}

async function onRemoveProduct(productId: string) {
  if (!modelRoute.value?.id) return;
  await admin.deleteEntity("productRoute", undefined, {
    productId,
    routeId: modelRoute.value.id,
  });
}

async function onDeletePriceVersion(versionId: string) {
  await admin.deleteEntity("routePrice", versionId);
}
</script>

<template>
  <div class="space-y-6">
    <!-- Breadcrumbs -->
    <AppBreadcrumb
      back-to="/admin/routes"
      :back-label="t('admin.routeDetail.backToRoutes')"
      :current-label="
        modelRoute ? `${modelRoute.provider} / ${modelRoute.model}` : routeId
      "
      :current-value="modelRoute?.id ?? routeId"
      :switch-items="routeSwitchItems"
      :switch-aria-label="t('admin.routeDetail.switchRoute')"
      @select="onSelectRoute"
    />

    <!-- Route not found -->
    <div v-if="!modelRoute" class="py-12">
      <AppEmptyState
        :title="t('admin.routeDetail.notFound')"
        :description="t('admin.routeDetail.notFoundDesc')"
        icon="i-lucide-git-branch"
      >
        <template #actions>
          <UButton
            to="/admin/routes"
            color="primary"
            icon="i-lucide-arrow-left"
          >
            {{ t("admin.routeDetail.backToRoutes") }}
          </UButton>
        </template>
      </AppEmptyState>
    </div>

    <!-- Route Content -->
    <div v-else class="space-y-6">
      <!-- Header Card -->
      <UCard>
        <div
          class="flex flex-col sm:flex-row sm:items-start justify-between gap-4"
        >
          <div class="flex items-start gap-3 min-w-0">
            <div class="p-2.5 rounded-lg bg-primary/10 text-primary shrink-0">
              <UIcon name="i-lucide-cpu" class="size-6" />
            </div>
            <div class="min-w-0 space-y-2">
              <div class="flex flex-wrap items-center gap-2">
                <h1 class="text-xl font-bold tracking-tight break-all">
                  {{ modelRoute.provider }} / {{ modelRoute.model }}
                </h1>
                <UBadge color="neutral" variant="outline" size="sm">
                  {{ modelRoute.variant }}
                </UBadge>
                <UBadge color="primary" variant="subtle" size="sm">
                  {{ modelRoute.kind }}
                </UBadge>
              </div>

              <div class="flex flex-col gap-1 text-xs text-muted">
                <div class="flex items-center gap-1.5 font-mono">
                  <span>ID:</span>
                  <AppCopyValue :value="String(modelRoute.id)" />
                </div>
                <div
                  v-if="modelRoute.createdAt"
                  class="flex items-center gap-1 whitespace-nowrap"
                >
                  <span>{{ t("admin.fields.createdAt") }}:</span>
                  <AppDateTime :value="String(modelRoute.createdAt)" />
                </div>
              </div>

              <!-- Quick route status summary -->
              <div class="flex flex-wrap items-center gap-2 pt-1">
                <UBadge
                  v-if="activePriceVersion"
                  color="success"
                  variant="subtle"
                  size="sm"
                  icon="i-lucide-check-circle"
                >
                  {{ t("admin.routes.activeRate") }} (v{{
                    activePriceVersion.version
                  }})
                </UBadge>
                <UBadge
                  v-else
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
            <UButton
              color="primary"
              size="xs"
              icon="i-lucide-plus"
              class="whitespace-nowrap shrink-0"
              @click="openCreatePriceModal"
            >
              {{ t("admin.routes.addPriceVersion") }}
            </UButton>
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
                  {{ routePriceVersions.length }}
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
                <th class="px-4 py-3 whitespace-nowrap">
                  {{ t("admin.fields.status") }}
                </th>
                <th class="px-4 py-3 text-right whitespace-nowrap">
                  {{ t("admin.actionsColumn") }}
                </th>
              </tr>
            </thead>
            <tbody class="divide-y divide-default">
              <tr v-if="routePriceVersions.length === 0">
                <td
                  colspan="6"
                  class="px-4 py-8 text-center text-muted text-sm"
                >
                  {{ t("admin.routes.noPricesConfigured") }}
                </td>
              </tr>
              <tr
                v-for="pv in routePriceVersions"
                :key="pv.id"
                class="hover:bg-muted/20 transition-colors"
              >
                <!-- Version -->
                <td
                  class="px-4 py-3 font-mono font-bold text-xs whitespace-nowrap"
                >
                  v{{ pv.version }}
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
                      v-for="(item, idx) in parseRoutePriceItems(pv.items || [])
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

                <!-- Status -->
                <td class="px-4 py-3 whitespace-nowrap">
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
                        `admin.routes.priceStatus.${getPriceVersionStatus(pv, activePriceVersion?.id)}`,
                      )
                    }}
                  </UBadge>
                </td>

                <!-- Actions -->
                <td class="px-4 py-3 text-right whitespace-nowrap">
                  <div class="flex items-center justify-end gap-1.5">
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
                      v-if="!pv.publishedAt"
                      color="error"
                      variant="ghost"
                      size="xs"
                      icon="i-lucide-trash-2"
                      @click="onDeletePriceVersion(pv.id)"
                    />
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
                <th class="px-4 py-3 text-right whitespace-nowrap">
                  {{ t("admin.actionsColumn") }}
                </th>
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
                    v-if="formatProductRouteRequires(ap.requires).length > 0"
                    class="flex flex-wrap gap-1"
                  >
                    <UBadge
                      v-for="req in formatProductRouteRequires(ap.requires)"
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

                <!-- Status toggle -->
                <td class="px-4 py-3">
                  <USwitch
                    :model-value="ap.isActive"
                    size="sm"
                    @update:model-value="
                      onToggleProductActive(ap.productId, ap.isActive)
                    "
                  />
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
                    <UButton
                      color="error"
                      variant="ghost"
                      size="xs"
                      icon="i-lucide-trash-2"
                      :title="t('admin.routes.removeProduct')"
                      @click="onRemoveProduct(ap.productId)"
                    />
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </UCard>

      <!-- Edit Route Modal -->
      <AdminEntityModal
        v-model:open="isEditModalOpen"
        action="route"
        mode="edit"
        :initial-data="modelRoute"
        @success="admin.load()"
      />

      <!-- Create Price Version Modal -->
      <AdminRoutePriceModal
        v-model:open="isPriceModalOpen"
        :route-id="modelRoute.id"
        :route-kind="modelRoute.kind"
        :next-version="nextPriceVersion"
        :initial-items="clonePriceItems"
        @success="admin.load()"
      />

      <!-- Assign / Edit Product Modal -->
      <AdminAssignProductModal
        v-model:open="isAssignProductModalOpen"
        :route-id="modelRoute.id"
        :edit-product="editingProduct"
        @success="admin.load()"
      />
    </div>
  </div>
</template>
