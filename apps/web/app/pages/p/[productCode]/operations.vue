<script setup lang="ts">
const { t } = useI18n();
const wallet = useWalletStore();
const { productCode, productName, syncWalletProduct } = useProductContext();

useHead({
  title: () => t("operations.pageTitle", { product: productName.value }),
});

watch(
  productCode,
  (code) => {
    if (!code) return;
    syncWalletProduct();
    void wallet.fetchOperations();
  },
  { immediate: true },
);

const isProductNotFound = computed(
  () => toApiError(wallet.operationsError).code === "PRODUCT_NOT_FOUND",
);

const columns = computed(() => [
  { key: "walletSeq", label: "#", class: "w-16 text-dimmed" },
  { key: "kind", label: t("operations.kind") },
  {
    key: "deltaMilli",
    label: t("operations.amount"),
    align: "right" as const,
  },
  {
    key: "balanceAfterMilli",
    label: t("operations.balanceAfter"),
    align: "right" as const,
  },
  {
    key: "debtAfterMilli",
    label: t("operations.debtAfter"),
    align: "right" as const,
  },
  {
    key: "createdAt",
    label: t("operations.createdAt"),
    align: "right" as const,
  },
]);
</script>

<template>
  <AppEmptyState
    v-if="isProductNotFound"
    icon="i-lucide-package-x"
    :title="t('products.notFoundTitle')"
    :description="t('products.notFoundDescription')"
  >
    <UButton
      to="/"
      color="primary"
      icon="i-lucide-arrow-left"
      :label="t('products.backToProducts')"
    />
  </AppEmptyState>

  <div v-else class="space-y-6">
    <AppPageHeader
      :title="t('operations.titleForProduct', { product: productName })"
      :description="t('operations.description')"
    >
      <template #actions>
        <UButton
          icon="i-lucide-refresh-cw"
          color="neutral"
          variant="outline"
          :label="t('common.refresh')"
          :loading="wallet.operationsLoading"
          @click="wallet.fetchOperations()"
        />
      </template>
    </AppPageHeader>

    <AppErrorState
      v-if="wallet.operationsError"
      :error="wallet.operationsError"
      :retrying="wallet.operationsLoading"
      @retry="wallet.fetchOperations()"
    />
    <UCard v-else :ui="{ body: 'p-0 sm:p-0' }">
      <AppDataTable
        :columns="columns"
        :rows="wallet.operations"
        :loading="wallet.operationsLoading"
        :empty-title="t('operations.empty')"
        :empty-description="t('operations.emptyDescription')"
      >
        <template #cell-kind="{ row }">
          <div class="flex flex-wrap items-center gap-2">
            <UBadge color="neutral" variant="subtle">{{
              operationKindLabel(row.kind)
            }}</UBadge>
            <UBadge v-if="row.partialUsage" color="neutral" variant="outline">
              {{ t("operations.partialUsage") }}
            </UBadge>
          </div>
        </template>
        <template #cell-deltaMilli="{ row }">
          <AppCredits :milli="row.deltaMilli" signed class="font-medium" />
        </template>
        <template #cell-balanceAfterMilli="{ row }">
          <AppCredits :milli="row.balanceAfterMilli" class="text-muted" />
        </template>
        <template #cell-debtAfterMilli="{ row }"
          ><AppCredits :milli="row.debtAfterMilli"
        /></template>
        <template #cell-createdAt="{ row }"
          ><AppDateTime :value="row.createdAt"
        /></template>
      </AppDataTable>
    </UCard>

    <div v-if="wallet.operationsHasMore" class="flex justify-center">
      <UButton
        color="neutral"
        variant="outline"
        :loading="wallet.operationsLoadingMore"
        @click="wallet.loadMoreOperations()"
      >
        {{ t("common.loadMore") }}
      </UButton>
    </div>
  </div>
</template>
