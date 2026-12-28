<script setup lang="ts">
definePageMeta({ layout: "admin" });

const { t } = useI18n();
const { product, productModalScope, productFeatures } = useAdminProduct();

useHead({
  title: () =>
    product.value
      ? `${product.value.name} · ${t("admin.nav.product.features")}`
      : t("admin.nav.product.features"),
});
</script>

<template>
  <div class="space-y-6">
    <AppPageHeader :title="t('admin.nav.product.features')" />

    <template v-if="product">
      <AdminDataTable
        section="features"
        :rows="productFeatures"
        :hide-columns="['id', 'productId']"
        :default-values="{ productId: product.id }"
        :locked-fields="['productId']"
        :scope="productModalScope"
        :can-edit="false"
        :can-delete="false"
        row-clickable
      />
    </template>
  </div>
</template>
