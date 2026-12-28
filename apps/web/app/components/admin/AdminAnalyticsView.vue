<script setup lang="ts">
const props = defineProps<{
  productId?: string;
  title?: string;
}>();

const { t, locale } = useI18n();
const admin = useAdminStore();

const ALL_PRODUCTS_VALUE = "__all__";
const selectedProductId = ref<string>(props.productId ?? ALL_PRODUCTS_VALUE);
const selectedDays = ref<number>(30);

watch(
  () => props.productId,
  (nextId) => {
    selectedProductId.value = nextId ?? ALL_PRODUCTS_VALUE;
  },
);

const isScoped = computed(() => Boolean(props.productId));

const isAllProducts = computed(
  () =>
    !isScoped.value &&
    (!selectedProductId.value ||
      selectedProductId.value === ALL_PRODUCTS_VALUE),
);

const effectiveProductId = computed(() =>
  isScoped.value
    ? props.productId
    : isAllProducts.value
      ? undefined
      : selectedProductId.value,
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
  const list =
    (admin.catalog.margin as Array<Record<string, any>> | undefined) ?? [];
  if (!effectiveProductId.value) return list;
  return list.filter((m) => m.productId === effectiveProductId.value);
});

const usageRows = ref<Array<Record<string, any>>>([]);
const usageLoading = ref(false);

async function loadUsage() {
  if (!admin.can("analytics:read")) return;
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
  if (!effectiveProductId.value) return usageRows.value;
  return usageRows.value.filter(
    (u) => u.productId === effectiveProductId.value,
  );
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

function formatUsdNanos(nanos: number): string {
  const usd = nanos / 1_000_000_000;
  return `$${usd.toFixed(Math.abs(usd) > 0 && Math.abs(usd) < 0.01 ? 4 : 2)}`;
}
</script>

<template>
  <div class="space-y-6">
    <div
      class="flex flex-col sm:flex-row sm:items-center justify-between gap-4"
    >
      <AppPageHeader
        :title="title || t('admin.nav.margins')"
        :info="t('admin.margins.info')"
      />

      <div class="flex flex-wrap items-center gap-2 shrink-0">
        <USelect
          v-if="!isScoped"
          v-model="selectedProductId"
          :items="productOptions"
          class="w-44 sm:w-52"
          size="xs"
        />

        <div
          class="flex items-center gap-0.5 rounded-md border border-default p-0.5"
        >
          <UButton
            v-for="option in [7, 30, 90]"
            :key="option"
            size="xs"
            :color="selectedDays === option ? 'primary' : 'neutral'"
            :variant="selectedDays === option ? 'soft' : 'ghost'"
            :label="t('admin.analytics.days', { count: option })"
            @click="selectedDays = option"
          />
        </div>

        <UButton
          color="neutral"
          variant="ghost"
          size="xs"
          icon="i-lucide-refresh-cw"
          :loading="usageLoading"
          @click="loadUsage"
        />
      </div>
    </div>

    <div class="grid grid-cols-2 lg:grid-cols-4 gap-4">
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
          marginPercent !== null
            ? t('admin.analytics.marginRate', { rate: marginPercent })
            : undefined
        "
        icon="i-lucide-trending-up"
      />
      <AppStatCard
        :label="t('admin.analytics.requests')"
        :value="new Intl.NumberFormat(locale).format(totalRequests)"
        icon="i-lucide-activity"
      />
    </div>

    <div class="grid grid-cols-1 lg:grid-cols-2 gap-6">
      <AdminUsageTrendChart
        :usage-rows="filteredUsage"
        :days="selectedDays"
        :loading="usageLoading"
      />
      <AdminMarginBreakdownChart
        :margin-rows="filteredMargins"
        :products="products"
        :group-by="isAllProducts ? 'product' : 'model'"
      />
    </div>

    <AdminDataTable
      section="margin"
      :rows="filteredMargins"
      :hide-columns="isScoped ? ['productId'] : undefined"
      :can-create="false"
      :can-edit="false"
      :can-delete="false"
    />

    <AdminDataTable
      section="usage"
      :rows="filteredUsage"
      :hide-columns="isScoped ? ['productId'] : undefined"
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
