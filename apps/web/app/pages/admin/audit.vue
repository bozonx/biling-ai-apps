<script setup lang="ts">
definePageMeta({ layout: "admin" });

const { t } = useI18n();
const admin = useAdminStore();
useHead({ title: () => t("admin.nav.audit") });

const rows = ref<Array<Record<string, any>>>([]);
const loading = ref(false);

async function loadAudit() {
  if (!admin.isAuthenticated) return;
  loading.value = true;
  try {
    rows.value = await admin.fetchAudit();
  } catch {
    rows.value = [];
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  if (admin.isAuthenticated) void loadAudit();
});

watch(
  () => admin.isAuthenticated,
  (auth) => {
    if (auth) void loadAudit();
  },
);
</script>

<template>
  <div class="space-y-6">
    <AppPageHeader
      :title="t('admin.nav.audit')"
      :info="t('admin.audit.info')"
    />

    <AdminDataTable
      section="audit"
      :rows="rows"
      :can-create="false"
      :can-edit="false"
      :can-delete="false"
    >
      <template #actions>
        <UButton
          color="neutral"
          variant="ghost"
          size="xs"
          icon="i-lucide-refresh-cw"
          :loading="loading"
          @click="loadAudit"
        >
          {{ t("common.refresh") }}
        </UButton>
      </template>
    </AdminDataTable>
  </div>
</template>
