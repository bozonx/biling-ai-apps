<script setup lang="ts">
definePageMeta({ layout: "admin" });

type PlanKindFilter = "all" | "base" | "bundle" | "addon";

const { t } = useI18n();
const admin = useAdminStore();

useHead({ title: () => t("admin.nav.plans") });

const selectedKind = ref<PlanKindFilter>("all");
const selectedProduct = ref<string>("all");

const allPlans = computed(
  () => (admin.catalog.plans as Array<Record<string, any>> | undefined) ?? [],
);

const products = computed(
  () =>
    (admin.catalog.products as Array<Record<string, any>> | undefined) ?? [],
);

const productFilterItems = computed(() => [
  { label: t("admin.plans.filters.allProducts"), value: "all" },
  ...products.value.map((p) => ({
    label: `${p.name} (${p.code})`,
    value: String(p.code),
  })),
]);

const kindCounts = computed(() => {
  const byProduct =
    selectedProduct.value === "all"
      ? allPlans.value
      : allPlans.value.filter(
          (p) =>
            Array.isArray(p.productScope) &&
            p.productScope.includes(selectedProduct.value),
        );

  return {
    all: byProduct.length,
    base: byProduct.filter((p) => p.kind === "base").length,
    bundle: byProduct.filter((p) => p.kind === "bundle").length,
    addon: byProduct.filter((p) => p.kind === "addon").length,
  };
});

const kindOptions = computed<
  Array<{ value: PlanKindFilter; label: string; icon?: string; count: number }>
>(() => [
  {
    value: "all",
    label: t("admin.plans.filters.allKinds"),
    count: kindCounts.value.all,
  },
  {
    value: "base",
    label: t("admin.enums.base"),
    count: kindCounts.value.base,
  },
  {
    value: "bundle",
    label: t("admin.enums.bundle"),
    icon: "i-lucide-boxes",
    count: kindCounts.value.bundle,
  },
  {
    value: "addon",
    label: t("admin.enums.addon"),
    count: kindCounts.value.addon,
  },
]);

const filteredPlans = computed(() => {
  return allPlans.value.filter((plan) => {
    if (selectedKind.value !== "all" && plan.kind !== selectedKind.value) {
      return false;
    }
    if (selectedProduct.value !== "all") {
      if (
        !Array.isArray(plan.productScope) ||
        !plan.productScope.includes(selectedProduct.value)
      ) {
        return false;
      }
    }
    return true;
  });
});

const hasActiveFilters = computed(
  () => selectedKind.value !== "all" || selectedProduct.value !== "all",
);

function resetFilters() {
  selectedKind.value = "all";
  selectedProduct.value = "all";
}

const createDefaultValues = computed<Record<string, any> | undefined>(() => {
  const defaults: Record<string, any> = {};
  if (selectedKind.value !== "all") {
    defaults.kind = selectedKind.value;
  }
  if (selectedProduct.value !== "all") {
    defaults.productScope = [selectedProduct.value];
  }
  return Object.keys(defaults).length > 0 ? defaults : undefined;
});
</script>

<template>
  <div class="space-y-6">
    <AppPageHeader
      :title="t('admin.nav.plans')"
      :info="t('admin.plans.info')"
    />

    <div
      class="flex flex-col sm:flex-row sm:items-center justify-between gap-3"
    >
      <div class="flex flex-wrap items-center gap-1.5">
        <UButton
          v-for="opt in kindOptions"
          :key="opt.value"
          :color="
            selectedKind === opt.value
              ? opt.value === 'bundle'
                ? 'info'
                : 'primary'
              : 'neutral'
          "
          :variant="selectedKind === opt.value ? 'soft' : 'ghost'"
          size="xs"
          :icon="opt.icon"
          @click="selectedKind = opt.value"
        >
          <span>{{ opt.label }}</span>
          <UBadge
            :color="selectedKind === opt.value ? 'primary' : 'neutral'"
            variant="subtle"
            size="xs"
            class="ml-1"
          >
            {{ opt.count }}
          </UBadge>
        </UButton>
      </div>

      <div class="flex items-center gap-2">
        <USelect
          v-if="products.length > 0"
          v-model="selectedProduct"
          :items="productFilterItems"
          value-key="value"
          size="sm"
          class="w-52"
        />
        <UButton
          v-if="hasActiveFilters"
          color="neutral"
          variant="ghost"
          size="xs"
          icon="i-lucide-x"
          @click="resetFilters"
        >
          {{ t("admin.plans.filters.reset") }}
        </UButton>
      </div>
    </div>

    <AdminDataTable
      section="plans"
      :rows="filteredPlans"
      :default-values="createDefaultValues"
      :can-edit="false"
      :can-delete="false"
      row-clickable
    />
  </div>
</template>
