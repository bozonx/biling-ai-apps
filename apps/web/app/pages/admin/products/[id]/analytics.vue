<script setup lang="ts">
definePageMeta({ layout: "admin" });

const { t } = useI18n();
const { product } = useAdminProduct();

useHead({
  title: () =>
    product.value
      ? `${product.value.name} · ${t("admin.nav.product.analytics")}`
      : t("admin.nav.product.analytics"),
});
</script>

<template>
  <AdminAnalyticsView
    v-if="product"
    :product-id="String(product.id)"
    :title="t('admin.nav.product.analytics')"
  />
</template>
