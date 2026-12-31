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
const usageLoadingMore = ref(false);
const usageHasMore = ref(false);
const usageFilterAccountId = ref("");
const usageFilterTraceId = ref("");
const usageLimit = ref(100);
const selectedUsageEvent = ref<Record<string, any> | null>(null);
const isUsageDetailOpen = ref(false);

function openUsageDetail(row: Record<string, any>) {
  selectedUsageEvent.value = row;
  isUsageDetailOpen.value = true;
}

async function loadUsage(append = false) {
  if (!admin.can("analytics:read")) return;
  if (append) {
    usageLoadingMore.value = true;
  } else {
    usageLoading.value = true;
  }
  try {
    const lastRow = append
      ? usageRows.value[usageRows.value.length - 1]
      : undefined;
    const rows = await admin.fetchUsage({
      productId: effectiveProductId.value,
      accountId: usageFilterAccountId.value.trim() || undefined,
      traceId: usageFilterTraceId.value.trim() || undefined,
      limit: usageLimit.value,
      before: lastRow?.occurredAt ? String(lastRow.occurredAt) : undefined,
    });
    usageHasMore.value = rows.length >= usageLimit.value;
    usageRows.value = append ? [...usageRows.value, ...rows] : rows;
  } catch {
    if (!append) usageRows.value = [];
    usageHasMore.value = false;
  } finally {
    usageLoading.value = false;
    usageLoadingMore.value = false;
  }
}

watch(effectiveProductId, () => {
  if (admin.isAuthenticated) void loadUsage();
});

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
          @click="loadUsage(false)"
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

    <div class="space-y-3">
      <form
        class="flex flex-wrap items-end gap-2"
        @submit.prevent="loadUsage(false)"
      >
        <UFormField :label="t('admin.fields.accountId')">
          <UInput
            v-model="usageFilterAccountId"
            :placeholder="t('admin.usageFilters.accountIdPlaceholder')"
            size="xs"
            class="w-60 font-mono"
          />
        </UFormField>
        <UFormField :label="t('admin.usageDetail.traceId')">
          <UInput
            v-model="usageFilterTraceId"
            :placeholder="t('admin.usageFilters.traceIdPlaceholder')"
            size="xs"
            class="w-52 font-mono"
          />
        </UFormField>
        <UButton
          type="submit"
          size="xs"
          color="primary"
          variant="soft"
          :loading="usageLoading"
          :label="t('admin.usageFilters.apply')"
        />
        <UButton
          v-if="usageFilterAccountId || usageFilterTraceId"
          type="button"
          size="xs"
          color="neutral"
          variant="ghost"
          :label="t('admin.usageFilters.clear')"
          @click="
            usageFilterAccountId = '';
            usageFilterTraceId = '';
            loadUsage(false);
          "
        />
      </form>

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
            @click="loadUsage(false)"
          >
            {{ t("common.refresh") }}
          </UButton>
        </template>
        <template #row-actions="{ row }">
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-lucide-eye"
            :label="t('admin.usageDetail.open')"
            @click="openUsageDetail(row as Record<string, any>)"
          />
        </template>
      </AdminDataTable>

      <div v-if="usageHasMore" class="flex justify-center">
        <UButton
          size="xs"
          color="neutral"
          variant="outline"
          :loading="usageLoadingMore"
          :label="t('admin.usageFilters.loadMore')"
          @click="loadUsage(true)"
        />
      </div>
    </div>

    <AdminUsageDetailModal
      v-model:open="isUsageDetailOpen"
      :event="selectedUsageEvent"
    />
  </div>
</template>
