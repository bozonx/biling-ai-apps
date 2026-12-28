<script setup lang="ts">
definePageMeta({ layout: "admin" });

type LimitsTab = "entitlements" | "quotas" | "policies";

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

const activeTab = ref<LimitsTab>("entitlements");

const tabItems = computed(() => [
  {
    label: `${t("admin.limits.tabs.entitlements")} (${productEntitlementKeys.value.length})`,
    value: "entitlements",
    icon: "i-lucide-key-round",
  },
  {
    label: `${t("admin.limits.tabs.quotas")} (${productQuotaKeys.value.length})`,
    value: "quotas",
    icon: "i-lucide-gauge",
  },
  {
    label: `${t("admin.limits.tabs.policies")} (${productLimitPolicies.value.length})`,
    value: "policies",
    icon: "i-lucide-shield-alert",
  },
]);
</script>

<template>
  <div class="space-y-6">
    <AppPageHeader :title="t('admin.nav.product.limits')" />

    <div v-if="product" class="space-y-4">
      <UTabs v-model="activeTab" :items="tabItems" :content="false" />

      <AdminDataTable
        v-if="activeTab === 'entitlements'"
        section="entitlementKeys"
        :rows="productEntitlementKeys"
        :hide-columns="['id', 'productId']"
        :default-values="{ productId: product.id }"
        :locked-fields="['productId']"
        :scope="productModalScope"
      />

      <AdminDataTable
        v-else-if="activeTab === 'quotas'"
        section="quotaKeys"
        :rows="productQuotaKeys"
        :hide-columns="['id', 'productId']"
        :default-values="{ productId: product.id }"
        :locked-fields="['productId']"
        :scope="productModalScope"
      />

      <AdminDataTable
        v-else
        section="limitPolicies"
        :rows="productLimitPolicies"
        :hide-columns="['id', 'productId']"
        :default-values="{ productId: product.id }"
        :locked-fields="['productId']"
        :scope="productModalScope"
      />
    </div>
  </div>
</template>
