<script setup lang="ts">
definePageMeta({ layout: "admin" });

const { t, locale } = useI18n();
const admin = useAdminStore();
useHead({ title: () => t("admin.nav.margins") });

const ALL_PRODUCTS_VALUE = "__all__";
const selectedProductId = ref<string>(ALL_PRODUCTS_VALUE);

const isAllProducts = computed(
  () =>
    !selectedProductId.value || selectedProductId.value === ALL_PRODUCTS_VALUE,
);

const products = computed(
  () =>
    (admin.catalog.products as Array<Record<string, any>> | undefined) ?? [],
);

const productOptions = computed(() => [
  { label: t("admin.allProducts"), value: ALL_PRODUCTS_VALUE },
  ...products.value.map((p) => ({
    label: `${p.name} (${p.code})`,
    value: p.id,
  })),
]);

const filteredMargins = computed(() => {
  const list = admin.catalog.margin as Array<Record<string, any>> | undefined;
  if (isAllProducts.value) return list ?? [];
  return list?.filter((m) => m.productId === selectedProductId.value) ?? [];
});

const usageRows = ref<Array<Record<string, any>>>([]);
const usageLoading = ref(false);

async function loadUsage() {
  usageLoading.value = true;
  try {
    usageRows.value = await admin.fetchUsage();
  } catch {
    usageRows.value = [];
  } finally {
    usageLoading.value = false;
  }
}

onMounted(() => {
  if (admin.isAuthenticated) void loadUsage();
});

watch(
  () => admin.isAuthenticated,
  (auth) => {
    if (auth) void loadUsage();
  },
);

const filteredUsage = computed(() => {
  if (isAllProducts.value) return usageRows.value;
  return usageRows.value.filter((u) => u.productId === selectedProductId.value);
});

const totalRevenueNanos = computed(() =>
  filteredMargins.value.reduce(
    (acc, row) => acc + Number(row.valueNanos ?? 0),
    0,
  ),
);

const totalCostNanos = computed(() =>
  filteredMargins.value.reduce(
    (acc, row) => acc + Number(row.costNanos ?? 0),
    0,
  ),
);

const totalMarginNanos = computed(() =>
  filteredMargins.value.reduce(
    (acc, row) => acc + Number(row.marginNanos ?? 0),
    0,
  ),
);

const totalRequests = computed(() =>
  filteredMargins.value.reduce(
    (acc, row) => acc + Number(row.requests ?? 0),
    0,
  ),
);

const marginPercent = computed(() => {
  if (totalRevenueNanos.value <= 0) return null;
  return ((totalMarginNanos.value / totalRevenueNanos.value) * 100).toFixed(1);
});

const formatUsdNanos = (nanos: number) => {
  const usd = nanos / 1_000_000_000;
  return `$${usd.toFixed(Math.abs(usd) > 0 && Math.abs(usd) < 0.01 ? 4 : 2)}`;
};
</script>

<template>
  <div class="space-y-6">
    <div
      class="flex flex-col sm:flex-row sm:items-center justify-between gap-4"
    >
      <AppPageHeader
        :title="t('admin.nav.margins')"
        :info="t('admin.margins.info')"
      />

      <div class="flex items-center gap-2 shrink-0">
        <span class="text-xs text-muted">
          {{ t("admin.filterByProduct") }}:
        </span>
        <USelect
          v-model="selectedProductId"
          :items="productOptions"
          class="w-48 sm:w-56"
          size="xs"
        />
      </div>
    </div>

    <!-- Summary KPIs -->
    <div class="grid grid-cols-2 lg:grid-cols-4 gap-4">
      <UCard>
        <div class="space-y-1">
          <p class="text-xs font-medium text-muted uppercase tracking-wider">
            {{ t("admin.analytics.revenue") }}
          </p>
          <p class="text-2xl font-bold tracking-tight">
            {{ formatUsdNanos(totalRevenueNanos) }}
          </p>
        </div>
      </UCard>

      <UCard>
        <div class="space-y-1">
          <p class="text-xs font-medium text-muted uppercase tracking-wider">
            {{ t("admin.analytics.cost") }}
          </p>
          <p class="text-2xl font-bold tracking-tight">
            {{ formatUsdNanos(totalCostNanos) }}
          </p>
        </div>
      </UCard>

      <UCard>
        <div class="space-y-1">
          <p class="text-xs font-medium text-muted uppercase tracking-wider">
            {{ t("admin.analytics.margin") }}
          </p>
          <p class="text-2xl font-bold tracking-tight">
            {{ formatUsdNanos(totalMarginNanos) }}
          </p>
          <p v-if="marginPercent !== null" class="text-xs text-muted">
            {{ t("admin.analytics.marginRate", { rate: marginPercent }) }}
          </p>
        </div>
      </UCard>

      <UCard>
        <div class="space-y-1">
          <p class="text-xs font-medium text-muted uppercase tracking-wider">
            {{ t("admin.analytics.requests") }}
          </p>
          <p class="text-2xl font-bold tracking-tight">
            {{ new Intl.NumberFormat(locale).format(totalRequests) }}
          </p>
        </div>
      </UCard>
    </div>

    <!-- Margin Breakdown Chart by Model -->
    <AdminMarginBreakdownChart
      :margin-rows="filteredMargins"
      :products="products"
      group-by="model"
    />

    <AdminDataTable
      section="margin"
      :rows="filteredMargins"
      :can-create="false"
      :can-edit="false"
      :can-delete="false"
    />

    <AdminDataTable
      section="usage"
      :rows="filteredUsage"
      :can-create="false"
      :can-edit="false"
      :can-delete="false"
    >
      <template #actions>
        <UButton
          color="neutral"
          variant="ghost"
          size="xs"
          icon="i-lucide-refresh-cw"
          :loading="usageLoading"
          @click="loadUsage"
        >
          {{ t("common.refresh") }}
        </UButton>
      </template>
    </AdminDataTable>
  </div>
</template>
