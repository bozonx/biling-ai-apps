<script setup lang="ts">
definePageMeta({ layout: "admin" });

const { t, locale } = useI18n();
const admin = useAdminStore();

useHead({ title: () => t("admin.overview.title") });

const ALL_PRODUCTS_VALUE = "__all__";
const selectedProductId = ref<string>(ALL_PRODUCTS_VALUE);
const selectedDays = ref<number>(30);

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
  const list =
    (admin.catalog.margin as Array<Record<string, any>> | undefined) ?? [];
  if (isAllProducts.value) return list;
  return list.filter((m) => m.productId === selectedProductId.value);
});

const canViewAnalytics = computed(() => admin.can("analytics:read"));
const canViewCatalog = computed(() => admin.can("catalog:read"));
const canViewCustomers = computed(() => admin.can("customers:read"));
const canWriteCustomers = computed(() => admin.can("customers:write"));

const usageRows = ref<Array<Record<string, any>>>([]);
const usageLoading = ref(false);

async function loadUsage() {
  if (!canViewAnalytics.value) return;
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
  if (admin.isAuthenticated && canViewAnalytics.value) void loadUsage();
});

watch(
  () => [admin.isAuthenticated, canViewAnalytics.value],
  ([auth, allowed]) => {
    if (auth && allowed) void loadUsage();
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

const totalCreditsMilli = computed(() =>
  filteredMargins.value.reduce(
    (acc, row) => acc + BigInt(row.creditsChargedMilli ?? 0),
    0n,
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

const productsCount = computed(() => products.value.length);
const bundlesCount = computed(() => {
  const plans = admin.catalog.plans as Array<Record<string, any>> | undefined;
  return plans?.filter((p) => p.kind === "bundle").length ?? 0;
});
const modelsCount = computed(() => admin.catalog.aiModels?.length ?? 0);
const openTasksCount = computed(() => {
  const tasks = admin.catalog.tasks as Array<Record<string, any>> | undefined;
  return tasks?.filter((item) => item.status === "open").length ?? 0;
});
</script>

<template>
  <div class="space-y-6">
    <div
      class="flex flex-col sm:flex-row sm:items-center justify-between gap-4"
    >
      <AppPageHeader
        :title="t('admin.overview.title')"
        :info="t('admin.overview.info')"
      />

      <div
        v-if="canViewAnalytics"
        class="flex flex-wrap items-center gap-2 shrink-0"
      >
        <USelect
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

    <!-- Open Tasks Alert -->
    <UAlert
      v-if="openTasksCount > 0 && canWriteCustomers"
      color="warning"
      variant="subtle"
      icon="i-lucide-alert-triangle"
      :title="t('admin.overview.openTasksAlert', { count: openTasksCount })"
    >
      <template #actions>
        <UButton to="/admin/tasks" color="warning" variant="soft" size="xs">
          {{ t("admin.nav.tasks") }}
        </UButton>
      </template>
    </UAlert>

    <!-- Financial KPI Cards -->
    <div v-if="canViewAnalytics" class="grid grid-cols-2 lg:grid-cols-4 gap-4">
      <UCard>
        <div class="space-y-1">
          <p class="text-xs font-medium text-muted uppercase tracking-wider">
            {{ t("admin.analytics.revenue") }}
          </p>
          <p class="text-2xl font-bold tracking-tight">
            {{ formatUsdNanos(totalRevenueNanos) }}
          </p>
          <p class="text-xs text-muted">
            {{
              t("admin.analytics.creditsCharged", {
                amount: formatCredits(totalCreditsMilli.toString(), locale),
              })
            }}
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
          <p class="text-xs text-muted">
            {{ t("admin.analytics.providerCostHint") }}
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
          <p class="text-xs text-muted">
            {{
              marginPercent !== null
                ? t("admin.analytics.marginRate", { rate: marginPercent })
                : "—"
            }}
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
          <p class="text-xs text-muted">
            <NuxtLink to="/admin/margins" class="hover:underline text-primary">
              {{ t("admin.analytics.openDetailedReport") }}
            </NuxtLink>
          </p>
        </div>
      </UCard>
    </div>

    <!-- Analytics Charts -->
    <div v-if="canViewAnalytics" class="grid grid-cols-1 lg:grid-cols-2 gap-6">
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

    <!-- Compact Catalog Summary Links -->
    <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
      <NuxtLink
        v-if="canViewCatalog"
        to="/admin/products"
        class="flex items-center justify-between rounded-lg border border-default px-4 py-3 hover:bg-elevated/60 transition-colors"
      >
        <span class="text-xs font-medium text-muted">
          {{ t("admin.overview.stats.products") }}
        </span>
        <span class="text-sm font-semibold">{{ productsCount }}</span>
      </NuxtLink>

      <NuxtLink
        v-if="canViewCatalog"
        to="/admin/bundles"
        class="flex items-center justify-between rounded-lg border border-default px-4 py-3 hover:bg-elevated/60 transition-colors"
      >
        <span class="text-xs font-medium text-muted">
          {{ t("admin.nav.plans") }}
        </span>
        <span class="text-sm font-semibold">{{ bundlesCount }}</span>
      </NuxtLink>

      <NuxtLink
        v-if="canViewCatalog"
        to="/admin/models"
        class="flex items-center justify-between rounded-lg border border-default px-4 py-3 hover:bg-elevated/60 transition-colors"
      >
        <span class="text-xs font-medium text-muted">
          {{ t("admin.overview.stats.models") }}
        </span>
        <span class="text-sm font-semibold">{{ modelsCount }}</span>
      </NuxtLink>

      <NuxtLink
        v-if="canViewCustomers"
        to="/admin/accounts"
        class="flex items-center justify-between rounded-lg border border-default px-4 py-3 hover:bg-elevated/60 transition-colors"
      >
        <span class="text-xs font-medium text-muted">
          {{ t("admin.nav.accounts") }}
        </span>
        <UIcon name="i-lucide-arrow-right" class="size-4 text-muted" />
      </NuxtLink>
    </div>
  </div>
</template>
