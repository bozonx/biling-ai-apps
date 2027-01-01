<script setup lang="ts">
definePageMeta({ layout: "admin" });

const { t } = useI18n();
const admin = useAdminStore();

useHead({ title: () => t("admin.nav.plans") });

const allPlans = computed(
  () => (admin.catalog.plans as Array<Record<string, any>> | undefined) ?? [],
);

const bundlePlans = computed(() =>
  allPlans.value.filter((plan) => plan.kind === "bundle"),
);
</script>

<template>
  <div class="space-y-6">
    <AppPageHeader
      :title="t('admin.nav.plans')"
      :info="t('admin.plans.bundlesInfo')"
    />

    <AdminDataTable
      section="plans"
      :rows="bundlePlans"
      :hide-columns="['kind', 'sortOrder']"
      :default-values="{ kind: 'bundle' }"
      :locked-fields="['kind']"
      :can-edit="false"
      :can-delete="false"
    />
  </div>
</template>
