<script setup lang="ts">
definePageMeta({ layout: "admin" });

const { t } = useI18n();
const admin = useAdminStore();
useHead({ title: () => t("admin.nav.margins") });

const ALL_PRODUCTS_VALUE = "__all__";
const selectedProductId = ref<string>(ALL_PRODUCTS_VALUE);

const isAllProducts = computed(
  () =>
    !selectedProductId.value || selectedProductId.value === ALL_PRODUCTS_VALUE,
);

const productOptions = computed(() => {
  const list = admin.catalog.products as Array<Record<string, any>> | undefined;
  return [
    { label: t("admin.allProducts"), value: ALL_PRODUCTS_VALUE },
    ...(list ?? []).map((p) => ({
      label: `${p.name} (${p.code})`,
      value: p.id,
    })),
  ];
});

const filteredMargins = computed(() => {
  const list = admin.catalog.margin as Array<Record<string, any>> | undefined;
  if (isAllProducts.value) return list ?? [];
  return list?.filter((m) => m.productId === selectedProductId.value) ?? [];
});

const filteredMarkups = computed(() => {
  const list = admin.catalog.markups as Array<Record<string, any>> | undefined;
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

    <AdminDataTable
      section="margin"
      :rows="filteredMargins"
      :can-create="false"
      :can-edit="false"
      :can-delete="false"
    />

    <AdminDataTable
      section="markups"
      :rows="filteredMarkups"
      :default-values="
        !isAllProducts ? { productId: selectedProductId } : undefined
      "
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
