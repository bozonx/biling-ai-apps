<script setup lang="ts">
definePageMeta({ layout: "admin" });

const { t } = useI18n();
const { product, productModalScope, productCreditPacks } = useAdminProduct();

useHead({
  title: () =>
    product.value
      ? `${product.value.name} · ${t("admin.nav.product.creditPacks")}`
      : t("admin.nav.product.creditPacks"),
});
</script>

<template>
  <div class="space-y-6">
    <AppPageHeader :title="t('admin.nav.product.creditPacks')" />

    <AdminDataTable
      v-if="product"
      section="creditPacks"
      :rows="productCreditPacks"
      :hide-columns="['id', 'productId']"
      :default-values="{ productId: product.id }"
      :locked-fields="['productId']"
      :scope="productModalScope"
    />
  </div>
</template>
