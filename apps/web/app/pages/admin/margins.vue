<script setup lang="ts">
definePageMeta({ layout: "admin" });

const { t } = useI18n();
useHead({ title: () => t("admin.nav.margins") });
</script>

<template>
  <AdminAnalyticsView :title="t('admin.nav.margins')" />
</template>
