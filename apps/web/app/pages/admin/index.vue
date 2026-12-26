<script setup lang="ts">
definePageMeta({ layout: "admin" });

const { t } = useI18n();
const admin = useAdminStore();

useHead({ title: () => t("admin.overview.title") });

const productsCount = computed(() => admin.catalog.products?.length ?? 0);
const plansCount = computed(() => admin.catalog.plans?.length ?? 0);
const modelsCount = computed(() => admin.catalog.aiModels?.length ?? 0);
const keysCount = computed(() => admin.catalog.keys?.length ?? 0);
const openTasksCount = computed(() => {
  const tasks = admin.catalog.tasks as Array<Record<string, any>> | undefined;
  return tasks?.filter((item) => item.status === "open").length ?? 0;
});
</script>

<template>
  <div class="space-y-6">
    <AppPageHeader
      :title="t('admin.overview.title')"
      :info="t('admin.overview.info')"
    />

    <!-- Quick Stat Cards -->
    <div class="grid grid-cols-2 sm:grid-cols-4 gap-4">
      <UCard>
        <div class="space-y-1">
          <p class="text-xs font-medium text-muted uppercase tracking-wider">
            {{ t("admin.overview.stats.products") }}
          </p>
          <p class="text-2xl font-bold tracking-tight">
            {{ productsCount }}
          </p>
        </div>
      </UCard>

      <UCard>
        <div class="space-y-1">
          <p class="text-xs font-medium text-muted uppercase tracking-wider">
            {{ t("admin.overview.stats.plans") }}
          </p>
          <p class="text-2xl font-bold tracking-tight">
            {{ plansCount }}
          </p>
        </div>
      </UCard>

      <UCard>
        <div class="space-y-1">
          <p class="text-xs font-medium text-muted uppercase tracking-wider">
            {{ t("admin.overview.stats.models") }}
          </p>
          <p class="text-2xl font-bold tracking-tight">
            {{ modelsCount }}
          </p>
        </div>
      </UCard>

      <UCard>
        <div class="space-y-1">
          <p class="text-xs font-medium text-muted uppercase tracking-wider">
            {{ t("admin.overview.stats.keys") }}
          </p>
          <p class="text-2xl font-bold tracking-tight">
            {{ keysCount }}
          </p>
        </div>
      </UCard>
    </div>

    <!-- Open Tasks Alert -->
    <UAlert
      v-if="openTasksCount > 0"
      color="warning"
      variant="subtle"
      icon="i-lucide-alert-triangle"
      :title="t('admin.overview.openTasksAlert', { count: openTasksCount })"
    >
      <template #actions>
        <UButton to="/admin/tasks" color="warning" variant="soft" size="xs">
          {{ t("admin.nav.tasks") }}
        </UButton>
      </template>
    </UAlert>

    <!-- Products Catalog Table -->
    <AdminDataTable
      section="products"
      :can-edit="false"
      :can-delete="false"
      row-clickable
    >
      <template #actions>
        <UButton
          to="/admin/products"
          color="neutral"
          variant="ghost"
          size="xs"
          trailing-icon="i-lucide-arrow-right"
        >
          {{ t("common.viewAll") }}
        </UButton>
      </template>
    </AdminDataTable>
  </div>
</template>
