<script setup lang="ts">
definePageMeta({ layout: "admin" });

const { t } = useI18n();
const admin = useAdminStore();
useHead({ title: () => t("admin.nav.staff") });

const searchQuery = ref("");
const members = ref<Array<Record<string, any>>>([]);
const loading = ref(false);

async function loadStaff() {
  if (!admin.isAuthenticated) return;
  loading.value = true;
  try {
    members.value = await admin.fetchStaff(searchQuery.value);
  } catch {
    members.value = [];
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  if (admin.isAuthenticated) void loadStaff();
});

watch(
  () => admin.isAuthenticated,
  (auth) => {
    if (auth) void loadStaff();
  },
);

function primaryBinding(member: Record<string, any>): string | null {
  const bindings = member.bindings as Array<{ subject?: string }> | undefined;
  return bindings?.[0]?.subject ?? null;
}

function roleColor(role: string) {
  if (role === "owner") return "error" as const;
  if (role === "admin") return "primary" as const;
  if (role === "support") return "info" as const;
  return "neutral" as const;
}
</script>

<template>
  <div class="space-y-6">
    <div
      class="flex flex-col sm:flex-row sm:items-center justify-between gap-4"
    >
      <AppPageHeader
        :title="t('admin.nav.staff')"
        :info="t('admin.staff.info')"
      />

      <form
        class="flex items-center gap-2 shrink-0"
        @submit.prevent="loadStaff"
      >
        <UInput
          v-model="searchQuery"
          :placeholder="t('admin.staff.searchPlaceholder')"
          icon="i-lucide-search"
          size="sm"
          class="w-64"
        />
        <UButton
          type="submit"
          color="neutral"
          variant="outline"
          size="sm"
          :loading="loading"
        >
          {{ t("common.search") }}
        </UButton>
      </form>
    </div>

    <UCard :ui="{ body: 'p-0 overflow-x-auto' }">
      <template #header>
        <div class="flex items-center justify-between gap-4">
          <div class="flex items-center gap-2">
            <h2 class="font-semibold text-base">
              {{ t("admin.nav.staff") }}
            </h2>
            <UBadge color="neutral" variant="subtle" size="sm">
              {{ members.length }}
            </UBadge>
          </div>
          <UButton
            color="neutral"
            variant="ghost"
            size="xs"
            icon="i-lucide-refresh-cw"
            :loading="loading"
            @click="loadStaff"
          >
            {{ t("common.refresh") }}
          </UButton>
        </div>
      </template>

      <div class="overflow-x-auto">
        <table class="w-full text-left text-sm">
          <thead class="bg-muted/40 text-muted font-medium text-xs">
            <tr>
              <th class="px-4 py-3 whitespace-nowrap">
                {{ t("admin.staff.name") }}
              </th>
              <th class="px-4 py-3 whitespace-nowrap">
                {{ t("admin.staff.roles") }}
              </th>
              <th class="px-4 py-3 whitespace-nowrap">
                {{ t("admin.staff.auditCount") }}
              </th>
              <th class="px-4 py-3 whitespace-nowrap">
                {{ t("admin.fields.createdAt") }}
              </th>
              <th class="px-4 py-3 text-right whitespace-nowrap">
                {{ t("common.actions") }}
              </th>
            </tr>
          </thead>
          <tbody class="divide-y divide-default">
            <tr v-if="!loading && members.length === 0">
              <td colspan="5" class="px-4 py-8 text-center text-muted">
                {{ t("admin.staff.empty") }}
              </td>
            </tr>
            <tr
              v-for="member in members"
              :key="member.id"
              class="hover:bg-muted/30 transition-colors"
            >
              <td class="px-4 py-3">
                <NuxtLink
                  :to="`/admin/staff/${member.id}`"
                  class="font-medium text-primary hover:underline block"
                >
                  {{
                    member.displayName ||
                    primaryBinding(member) ||
                    t("admin.staff.unnamed")
                  }}
                </NuxtLink>
                <div class="text-xs text-muted font-mono mt-0.5">
                  {{ member.id }}
                </div>
              </td>
              <td class="px-4 py-3">
                <div class="flex flex-wrap gap-1.5">
                  <UBadge
                    v-for="r in member.staffRoles || []"
                    :key="r.role"
                    :color="roleColor(r.role)"
                    variant="subtle"
                    size="xs"
                  >
                    {{ t(`admin.staff.roleNames.${r.role}`) }}
                  </UBadge>
                </div>
              </td>
              <td class="px-4 py-3 text-muted tabular-nums">
                {{ member._count?.auditLogs ?? 0 }}
              </td>
              <td class="px-4 py-3 whitespace-nowrap text-muted text-xs">
                <AppDateTime
                  v-if="member.createdAt"
                  :value="String(member.createdAt)"
                />
              </td>
              <td class="px-4 py-3 text-right whitespace-nowrap">
                <UButton
                  :to="`/admin/staff/${member.id}`"
                  color="neutral"
                  variant="ghost"
                  size="xs"
                  icon="i-lucide-arrow-right"
                >
                  {{ t("common.open") }}
                </UButton>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </UCard>
  </div>
</template>
