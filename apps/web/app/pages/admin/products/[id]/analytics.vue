<script setup lang="ts">
definePageMeta({ layout: "admin" });

const { t } = useI18n();
const admin = useAdminStore();
const { product, productMargins } = useAdminProduct();

useHead({
  title: () =>
    product.value
      ? `${product.value.name} · ${t("admin.nav.product.analytics")}`
      : t("admin.nav.product.analytics"),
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
  if (!product.value?.id) return [];
  return usageRows.value.filter((u) => u.productId === product.value?.id);
});

const totalRevenueNanos = computed(() =>
  productMargins.value.reduce(
    (acc, row) => acc + Number(row.valueNanos ?? 0),
    0,
  ),
);
const totalCostNanos = computed(() =>
  productMargins.value.reduce(
    (acc, row) => acc + Number(row.costNanos ?? 0),
    0,
  ),
);
const totalMarginNanos = computed(() =>
  productMargins.value.reduce(
    (acc, row) => acc + Number(row.marginNanos ?? 0),
    0,
  ),
);
const totalRequests = computed(() =>
  productMargins.value.reduce((acc, row) => acc + Number(row.requests ?? 0), 0),
);
const marginPercent = computed(() => {
  if (totalRevenueNanos.value <= 0) return null;
  return ((totalMarginNanos.value / totalRevenueNanos.value) * 100).toFixed(1);
});

function formatUsdNanos(nanos: number): string {
  const usd = nanos / 1_000_000_000;
  return `$${usd.toFixed(Math.abs(usd) > 0 && Math.abs(usd) < 0.01 ? 4 : 2)}`;
}
</script>

<template>
  <div class="space-y-6">
    <AppPageHeader
      :title="t('admin.nav.product.analytics')"
      :info="t('admin.margins.info')"
    />

    <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <AppStatCard
        :label="t('admin.analytics.revenue')"
        :value="formatUsdNanos(totalRevenueNanos)"
        icon="i-lucide-dollar-sign"
      />
      <AppStatCard
        :label="t('admin.analytics.cost')"
        :value="formatUsdNanos(totalCostNanos)"
        :hint="t('admin.analytics.providerCostHint')"
        icon="i-lucide-cpu"
      />
      <AppStatCard
        :label="t('admin.analytics.margin')"
        :value="formatUsdNanos(totalMarginNanos)"
        :hint="
          marginPercent
            ? t('admin.analytics.marginRate', { rate: marginPercent })
            : undefined
        "
        icon="i-lucide-trending-up"
      />
      <AppStatCard
        :label="t('admin.analytics.requests')"
        :value="totalRequests.toLocaleString()"
        icon="i-lucide-activity"
      />
    </div>

    <div class="grid gap-6 lg:grid-cols-2">
      <AdminUsageTrendChart
        :usage-rows="filteredUsage"
        :days="30"
        :loading="usageLoading"
      />
      <AdminMarginBreakdownChart
        :margin-rows="productMargins"
        group-by="model"
      />
    </div>

    <AdminDataTable
      section="margin"
      :rows="productMargins"
      :hide-columns="['productId']"
      :can-create="false"
      :can-edit="false"
      :can-delete="false"
    />
  </div>
</template>
