<script setup lang="ts">
definePageMeta({ layout: "admin" });

const { t } = useI18n();
const { product, productModalScope, productEntitlementKeys } =
  useAdminProduct();

useHead({
  title: () =>
    product.value
      ? `${product.value.name} · ${t("admin.nav.product.entitlements")}`
      : t("admin.nav.product.entitlements"),
});
</script>

<template>
  <div class="space-y-6">
    <AppPageHeader :title="t('admin.nav.product.entitlements')" />

    <AdminDataTable
      v-if="product"
      section="entitlementKeys"
      :rows="productEntitlementKeys"
      :hide-columns="['id', 'productId']"
      :default-values="{ productId: product.id }"
      :locked-fields="['productId']"
      :scope="productModalScope"
      row-click-edit
    />
  </div>
</template>
