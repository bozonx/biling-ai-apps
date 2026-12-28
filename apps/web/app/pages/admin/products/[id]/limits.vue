<script setup lang="ts">
definePageMeta({ layout: "admin" });

const { t } = useI18n();
const {
  product,
  productModalScope,
  productLimitPolicies,
  productQuotaKeys,
  productEntitlementKeys,
} = useAdminProduct();

useHead({
  title: () =>
    product.value
      ? `${product.value.name} · ${t("admin.nav.product.limits")}`
      : t("admin.nav.product.limits"),
});
</script>

<template>
  <div class="space-y-6">
    <AppPageHeader :title="t('admin.nav.product.limits')" />

    <template v-if="product">
      <AdminDataTable
        section="limitPolicies"
        :rows="productLimitPolicies"
        :hide-columns="['id', 'productId']"
        :default-values="{ productId: product.id }"
        :locked-fields="['productId']"
        :scope="productModalScope"
      />

      <AdminDataTable
        section="quotaKeys"
        :rows="productQuotaKeys"
        :hide-columns="['id', 'productId']"
        :default-values="{ productId: product.id }"
        :locked-fields="['productId']"
        :scope="productModalScope"
      />

      <AdminDataTable
        section="entitlementKeys"
        :rows="productEntitlementKeys"
        :hide-columns="['id', 'productId']"
        :default-values="{ productId: product.id }"
        :locked-fields="['productId']"
        :scope="productModalScope"
      />
    </template>
  </div>
</template>
