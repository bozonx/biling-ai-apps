<script setup lang="ts">
definePageMeta({ layout: "admin" });

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const { product } = useAdminProduct();

const tabs = computed(() => [
  {
    value: "overview",
    slot: "overview" as const,
    label: t("admin.analytics.overviewTab"),
  },
  {
    value: "usage",
    slot: "usage" as const,
    label: t("admin.analytics.usageTab"),
  },
]);
const tab = computed({
  get: () => (route.query.tab === "usage" ? "usage" : "overview"),
  set: (value) => {
    void router.replace({
      query: { ...route.query, tab: value === "usage" ? value : undefined },
      hash: route.hash,
    });
  },
});
const accountId = computed(() =>
  typeof route.query.accountId === "string" ? route.query.accountId : undefined,
);

useHead({
  title: () =>
    product.value
      ? `${product.value.name} · ${t("admin.nav.product.analytics")}`
      : t("admin.nav.product.analytics"),
});
</script>

<template>
  <div v-if="product" class="space-y-6">
    <AppPageHeader
      :title="t('admin.nav.product.analytics')"
      :info="t('admin.margins.info')"
    />

    <UTabs v-model="tab" :items="tabs">
      <template #overview>
        <AdminAnalyticsView :product-id="String(product.id)" />
      </template>
      <template #usage>
        <AdminUsageJournal
          :product-id="String(product.id)"
          :account-id="accountId"
        />
      </template>
    </UTabs>
  </div>
</template>
