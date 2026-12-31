<script setup lang="ts">
definePageMeta({ layout: "admin" });

const { t } = useI18n();
const {
  product,
  productModalScope,
  productAiModels,
  productMarkups,
  productMargins,
  productProviderCredentials,
} = useAdminProduct();

useHead({
  title: () =>
    product.value
      ? `${product.value.name} · ${t("admin.nav.product.models")}`
      : t("admin.nav.product.models"),
});
</script>

<template>
  <div class="space-y-6">
    <AppPageHeader :title="t('admin.nav.product.models')" />

    <AdminProductAiModelsCard
      v-if="product"
      :product-id="product.id"
      :product-models="productAiModels"
      :markups="productMarkups"
      :margins="productMargins"
      :provider-credentials="productProviderCredentials"
      :scope="productModalScope"
    />
  </div>
</template>
