<script setup lang="ts">
definePageMeta({ layout: "admin" });

type PlanKindFilter = "all" | "base" | "addon";

const { t } = useI18n();
const { product, productModalScope, productPlans } = useAdminProduct();

useHead({
  title: () =>
    product.value
      ? `${product.value.name} · ${t("admin.nav.product.plans")}`
      : t("admin.nav.product.plans"),
});

const selectedKind = ref<PlanKindFilter>("all");

const singleProductPlans = computed(() =>
  productPlans.value.filter((p) => p.kind !== "bundle"),
);

const productBundles = computed(() =>
  productPlans.value.filter((p) => p.kind === "bundle"),
);

const kindOptions = computed<
  Array<{ value: PlanKindFilter; label: string; count: number }>
>(() => [
  {
    value: "all",
    label: t("admin.plans.filters.allKinds"),
    count: singleProductPlans.value.length,
  },
  {
    value: "base",
    label: t("admin.enums.base"),
    count: singleProductPlans.value.filter((p) => p.kind === "base").length,
  },
  {
    value: "addon",
    label: t("admin.enums.addon"),
    count: singleProductPlans.value.filter((p) => p.kind === "addon").length,
  },
]);

const filteredPlans = computed(() => {
  if (selectedKind.value === "all") return singleProductPlans.value;
  return singleProductPlans.value.filter((p) => p.kind === selectedKind.value);
});

const createDefaultValues = computed<Record<string, any> | undefined>(() => {
  if (!product.value?.code) return undefined;
  return {
    productScope: [product.value.code],
    kind: selectedKind.value === "addon" ? "addon" : "base",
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
        :hide-columns="['id', 'productScope']"
        :default-values="createDefaultValues"
        :locked-fields="['productScope']"
        :scope="productModalScope"
        :can-edit="false"
        :can-delete="false"
        row-clickable
      />

      <UCard v-if="productBundles.length > 0">
        <template #header>
          <div class="flex items-center justify-between gap-2">
            <div>
              <div class="flex items-center gap-2">
                <h2 class="font-semibold text-sm">
                  {{ t("admin.plans.includedInBundles") }}
                </h2>
                <UBadge color="info" variant="subtle" size="xs">
                  {{ productBundles.length }}
                </UBadge>
              </div>
              <p class="text-xs text-muted mt-0.5">
                {{ t("admin.plans.includedInBundlesDesc") }}
              </p>
            </div>
          </div>
        </template>

        <div class="flex flex-wrap gap-2">
          <NuxtLink
            v-for="bundle in productBundles"
            :key="String(bundle.id)"
            :to="`/admin/bundles/${bundle.id}`"
            class="inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-default bg-muted/20 hover:bg-muted/50 text-sm transition-colors"
          >
            <UIcon name="i-lucide-boxes" class="size-4 text-info shrink-0" />
            <span class="font-medium">{{ bundle.name }}</span>
            <span class="text-xs text-muted font-mono">
              ({{ bundle.code }})
            </span>
            <UBadge color="neutral" variant="subtle" size="xs">
              {{
                Array.isArray(bundle.productScope)
                  ? bundle.productScope.length
                  : 0
              }}
            </UBadge>
            <UIcon
              name="i-lucide-arrow-right"
              class="size-3.5 text-muted shrink-0"
            />
          </NuxtLink>
        </div>
      </UCard>
    </div>
  </div>
</template>
