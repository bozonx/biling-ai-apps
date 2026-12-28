<script setup lang="ts">
definePageMeta({ layout: "admin" });

type PlanKindFilter = "all" | "base" | "bundle" | "addon";

const { t } = useI18n();
const { product, productModalScope, productPlans } = useAdminProduct();

useHead({
  title: () =>
    product.value
      ? `${product.value.name} · ${t("admin.nav.product.plans")}`
      : t("admin.nav.product.plans"),
});

const selectedKind = ref<PlanKindFilter>("all");

const kindOptions = computed<
  Array<{ value: PlanKindFilter; label: string; count: number }>
>(() => [
  {
    value: "all",
    label: t("admin.plans.filters.allKinds"),
    count: productPlans.value.length,
  },
  {
    value: "base",
    label: t("admin.enums.base"),
    count: productPlans.value.filter((p) => p.kind === "base").length,
  },
  {
    value: "bundle",
    label: t("admin.enums.bundle"),
    count: productPlans.value.filter((p) => p.kind === "bundle").length,
  },
  {
    value: "addon",
    label: t("admin.enums.addon"),
    count: productPlans.value.filter((p) => p.kind === "addon").length,
  },
]);

const filteredPlans = computed(() => {
  if (selectedKind.value === "all") return productPlans.value;
  return productPlans.value.filter((p) => p.kind === selectedKind.value);
});

const createDefaultValues = computed<Record<string, any> | undefined>(() => {
  if (!product.value?.code) return undefined;
  return {
    productScope: [product.value.code],
    ...(selectedKind.value !== "all" ? { kind: selectedKind.value } : {}),
  };
});
</script>

<template>
  <div class="space-y-6">
    <AppPageHeader
      :title="t('admin.nav.product.plans')"
      :info="t('admin.plans.info')"
    />

    <div v-if="product" class="space-y-4">
      <div class="flex flex-wrap items-center gap-1.5">
        <UButton
          v-for="opt in kindOptions"
          :key="opt.value"
          :color="selectedKind === opt.value ? 'primary' : 'neutral'"
          :variant="selectedKind === opt.value ? 'solid' : 'soft'"
          size="xs"
          @click="selectedKind = opt.value"
        >
          <span>{{ opt.label }}</span>
          <UBadge color="neutral" variant="subtle" size="xs" class="ml-1">
            {{ opt.count }}
          </UBadge>
        </UButton>
      </div>

      <AdminDataTable
        section="plans"
        :rows="filteredPlans"
        :hide-columns="['id']"
        :default-values="createDefaultValues"
        :scope="productModalScope"
        :can-edit="false"
        :can-delete="false"
        row-clickable
      />
    </div>
  </div>
</template>
