<script setup lang="ts">
definePageMeta({ layout: "admin" });

const { t } = useI18n();
const admin = useAdminStore();

useHead({ title: () => t("admin.nav.economy") });

const ALL_PRODUCTS_VALUE = "__all__";
const selectedProductId = ref<string>(ALL_PRODUCTS_VALUE);

const products = computed(
  () =>
    (admin.catalog.products as Array<Record<string, any>> | undefined) ?? [],
);

const isAllProducts = computed(
  () =>
    !selectedProductId.value || selectedProductId.value === ALL_PRODUCTS_VALUE,
);

const selectedProduct = computed(() =>
  isAllProducts.value
    ? undefined
    : products.value.find((p) => p.id === selectedProductId.value),
);

const productOptions = computed(() => [
  { label: t("admin.allProducts"), value: ALL_PRODUCTS_VALUE },
  ...products.value.map((p) => ({
    label: `${p.name} (${p.code})`,
    value: p.id,
  })),
]);

const filteredPlans = computed(() => {
  const list =
    (admin.catalog.plans as Array<Record<string, any>> | undefined) ?? [];
  if (!selectedProduct.value) return list;
  const code = selectedProduct.value.code;
  return list.filter(
    (p) => Array.isArray(p.productScope) && p.productScope.includes(code),
  );
});

const filteredCreditPacks = computed(() => {
  const list =
    (admin.catalog.creditPacks as Array<Record<string, any>> | undefined) ?? [];
  if (isAllProducts.value) return list;
  return list.filter((p) => p.productId === selectedProductId.value);
});

const filteredFeatures = computed(() => {
  const list =
    (admin.catalog.features as Array<Record<string, any>> | undefined) ?? [];
  if (isAllProducts.value) return list;
  return list.filter((f) => f.productId === selectedProductId.value);
});

const filteredFeatureIds = computed(
  () => new Set(filteredFeatures.value.map((f) => f.id)),
);

const filteredPrices = computed(() => {
  const list =
    (admin.catalog.prices as Array<Record<string, any>> | undefined) ?? [];
  if (isAllProducts.value) return list;
  return list.filter((p) => filteredFeatureIds.value.has(p.featureId));
});

const filteredRates = computed(() => {
  const list =
    (admin.catalog.rates as Array<Record<string, any>> | undefined) ?? [];
  if (isAllProducts.value) return list;
  return list.filter((r) => r.productId === selectedProductId.value);
});

const filteredMarkups = computed(() => {
  const list =
    (admin.catalog.markups as Array<Record<string, any>> | undefined) ?? [];
  if (isAllProducts.value) return list;
  return list.filter((m) => m.productId === selectedProductId.value);
});

const filteredMargin = computed(() => {
  const list =
    (admin.catalog.margin as Array<Record<string, any>> | undefined) ?? [];
  if (isAllProducts.value) return list;
  return list.filter((m) => m.productId === selectedProductId.value);
});

const fixedFeaturesCount = computed(
  () => filteredFeatures.value.filter((f) => f.pricing === "fixed").length,
);

const meteredFeaturesCount = computed(
  () => filteredFeatures.value.filter((f) => f.pricing === "metered").length,
);

const activeRateUsd = computed(() => {
  const published = filteredRates.value
    .filter((r) => Boolean(r.publishedAt))
    .sort((a, b) => Number(b.version ?? 0) - Number(a.version ?? 0));
  const latest = published[0] ?? filteredRates.value[0];
  if (!latest || latest.creditValueMicros === undefined) return null;
  const usd = Number(latest.creditValueMicros) / 1_000_000;
  return `$${usd
    .toFixed(usd < 0.01 ? 6 : 4)
    .replace(/0+$/, "")
    .replace(/\.$/, "")}`;
});

const totalCostUsd = computed(() => {
  const nanos = filteredMargin.value.reduce(
    (acc, row) => acc + Number(row.costNanos ?? 0),
    0,
  );
  return `$${(nanos / 1_000_000_000).toFixed(4)}`;
});

const totalMarginUsd = computed(() => {
  const nanos = filteredMargin.value.reduce(
    (acc, row) => acc + Number(row.marginNanos ?? 0),
    0,
  );
  return `$${(nanos / 1_000_000_000).toFixed(4)}`;
});

const productEditUrl = computed(() =>
  !isAllProducts.value
    ? `/admin/products/${selectedProductId.value}`
    : "/admin/products",
);
</script>

<template>
  <div class="space-y-6">
    <div
      class="flex flex-col sm:flex-row sm:items-center justify-between gap-4"
    >
      <AppPageHeader
        :title="t('admin.economy.title')"
        :info="t('admin.economy.info')"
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
        <UButton
          v-if="!isAllProducts"
          :to="productEditUrl"
          color="neutral"
          variant="soft"
          size="xs"
          trailing-icon="i-lucide-arrow-right"
        >
          {{ t("admin.economy.openProduct") }}
        </UButton>
      </div>
    </div>

    <!-- Summary Metrics -->
    <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
      <UCard>
        <div class="space-y-1">
          <p class="text-xs font-medium text-muted uppercase tracking-wider">
            {{ t("admin.economy.stats.plans") }}
          </p>
          <p class="text-2xl font-bold tracking-tight">
            {{ filteredPlans.length }}
          </p>
        </div>
      </UCard>

      <UCard>
        <div class="space-y-1">
          <p class="text-xs font-medium text-muted uppercase tracking-wider">
            {{ t("admin.economy.stats.creditPacks") }}
          </p>
          <p class="text-2xl font-bold tracking-tight">
            {{ filteredCreditPacks.length }}
          </p>
        </div>
      </UCard>

      <UCard>
        <div class="space-y-1">
          <p class="text-xs font-medium text-muted uppercase tracking-wider">
            {{ t("admin.economy.stats.features") }}
          </p>
          <p class="text-2xl font-bold tracking-tight">
            {{ filteredFeatures.length }}
          </p>
          <p class="text-xs text-muted">
            {{
              t("admin.economy.stats.featuresBreakdown", {
                fixed: fixedFeaturesCount,
                metered: meteredFeaturesCount,
              })
            }}
          </p>
        </div>
      </UCard>

      <UCard>
        <div class="space-y-1">
          <p class="text-xs font-medium text-muted uppercase tracking-wider">
            {{ t("admin.economy.stats.creditRate") }}
          </p>
          <p class="text-2xl font-bold tracking-tight">
            {{ activeRateUsd ?? "—" }}
          </p>
          <p class="text-xs text-muted">
            {{ t("admin.economy.stats.creditRateHint") }}
          </p>
        </div>
      </UCard>

      <UCard>
        <div class="space-y-1">
          <p class="text-xs font-medium text-muted uppercase tracking-wider">
            {{ t("admin.economy.stats.margin") }}
          </p>
          <p class="text-2xl font-bold tracking-tight">
            {{ totalMarginUsd }}
          </p>
          <p class="text-xs text-muted">
            {{ t("admin.economy.stats.cost", { cost: totalCostUsd }) }}
          </p>
        </div>
      </UCard>
    </div>

    <!-- Storefront: Plans & Credit Packs -->
    <div class="space-y-4">
      <div class="flex items-center justify-between">
        <div>
          <h2 class="text-base font-semibold">
            {{ t("admin.economy.storefrontTitle") }}
          </h2>
          <p class="text-xs text-muted">
            {{ t("admin.economy.storefrontInfo") }}
          </p>
        </div>
      </div>

      <AdminDataTable
        section="plans"
        :rows="filteredPlans"
        :can-create="false"
        :can-edit="false"
        :can-delete="false"
        row-clickable
      >
        <template #actions>
          <UButton
            to="/admin/plans"
            color="neutral"
            variant="ghost"
            size="xs"
            trailing-icon="i-lucide-arrow-right"
          >
            {{ t("admin.economy.managePlans") }}
          </UButton>
        </template>
      </AdminDataTable>

      <AdminDataTable
        section="creditPacks"
        :rows="filteredCreditPacks"
        :can-create="false"
        :can-edit="false"
        :can-delete="false"
      >
        <template #actions>
          <UButton
            :to="productEditUrl"
            color="neutral"
            variant="ghost"
            size="xs"
            trailing-icon="i-lucide-arrow-right"
          >
            {{ t("admin.economy.manageInProducts") }}
          </UButton>
        </template>
      </AdminDataTable>
    </div>

    <!-- Internal Economy: Rates, Markups, Feature Prices -->
    <div class="space-y-4">
      <div class="flex items-center justify-between">
        <div>
          <h2 class="text-base font-semibold">
            {{ t("admin.economy.internalTitle") }}
          </h2>
          <p class="text-xs text-muted">
            {{ t("admin.economy.internalInfo") }}
          </p>
        </div>
      </div>

      <AdminDataTable
        section="rates"
        :rows="filteredRates"
        :can-create="false"
        :can-edit="false"
        :can-delete="false"
      >
        <template #actions>
          <UButton
            to="/admin/pricing"
            color="neutral"
            variant="ghost"
            size="xs"
            trailing-icon="i-lucide-arrow-right"
          >
            {{ t("admin.economy.managePricing") }}
          </UButton>
        </template>
      </AdminDataTable>

      <AdminDataTable
        section="markups"
        :rows="filteredMarkups"
        :can-create="false"
        :can-edit="false"
        :can-delete="false"
      >
        <template #actions>
          <UButton
            to="/admin/margins"
            color="neutral"
            variant="ghost"
            size="xs"
            trailing-icon="i-lucide-arrow-right"
          >
            {{ t("admin.economy.manageMargins") }}
          </UButton>
        </template>
      </AdminDataTable>

      <AdminDataTable
        section="prices"
        :rows="filteredPrices"
        :can-create="false"
        :can-edit="false"
        :can-delete="false"
      >
        <template #actions>
          <UButton
            to="/admin/pricing"
            color="neutral"
            variant="ghost"
            size="xs"
            trailing-icon="i-lucide-arrow-right"
          >
            {{ t("admin.economy.managePricing") }}
          </UButton>
        </template>
      </AdminDataTable>
    </div>
  </div>
</template>
