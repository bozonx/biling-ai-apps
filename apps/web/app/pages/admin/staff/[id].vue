<script setup lang="ts">
definePageMeta({ layout: "admin" });

const { t } = useI18n();
const route = useRoute();
const admin = useAdminStore();

const ALL_ROLES = ["owner", "admin", "analyst", "support", "viewer"] as const;

const canManageStaff = computed(() => admin.can("staff:manage"));

const staffId = computed(() => String(route.params.id || ""));
const member = ref<Record<string, any> | null>(null);
const loading = ref(false);
const saving = ref(false);
const saveMessage = ref("");
const saveError = ref("");

const displayNameInput = ref("");
const selectedRoles = ref<string[]>([]);

useHead({
  title: () =>
    member.value?.displayName
      ? String(member.value.displayName)
      : `${t("admin.nav.staff")} (${staffId.value.slice(0, 8)})`,
});

async function loadMember() {
  if (!admin.isAuthenticated || !staffId.value) return;
  loading.value = true;
  try {
    const data = await admin.fetchStaffDetail(staffId.value);
    member.value = data;
    displayNameInput.value = String(data?.displayName || "");
    selectedRoles.value = Array.isArray(data?.staffRoles)
      ? data.staffRoles.map((r: { role: string }) => r.role)
      : [];
  } catch {
    member.value = null;
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  if (admin.isAuthenticated) void loadMember();
});

watch([() => admin.isAuthenticated, () => staffId.value], ([auth]) => {
  if (auth) void loadMember();
});

function toggleRole(role: string) {
  if (selectedRoles.value.includes(role)) {
    if (selectedRoles.value.length <= 1) return;
    selectedRoles.value = selectedRoles.value.filter((r) => r !== role);
  } else {
    selectedRoles.value = [...selectedRoles.value, role];
  }
}

async function saveChanges() {
  if (!staffId.value || selectedRoles.value.length === 0) return;
  saving.value = true;
  saveMessage.value = "";
  saveError.value = "";
  try {
    await admin.updateStaff(staffId.value, {
      displayName: displayNameInput.value.trim() || null,
      roles: selectedRoles.value,
    });
    saveMessage.value = t("admin.staff.saved");
    await loadMember();
  } catch {
    saveError.value = t("admin.failed");
  } finally {
    saving.value = false;
  }
}

function roleColor(role: string) {
  if (role === "owner") return "error" as const;
  if (role === "admin") return "primary" as const;
  if (role === "analyst") return "warning" as const;
  if (role === "support") return "info" as const;
  return "neutral" as const;
}

function actionLabel(action: string): string {
  const key = `admin.audit.actions.${action}`;
  const translated = t(key);
  return translated === key ? action : translated;
}
</script>

<template>
  <div class="space-y-6">
    <AppBreadcrumb
      back-to="/admin/staff"
      :back-label="t('admin.staff.backToStaff')"
      :current-label="member?.displayName || staffId"
    />

    <div v-if="!loading && !member" class="py-12">
      <AppEmptyState
        :title="t('admin.staff.notFound')"
        :description="t('admin.staff.notFoundDesc')"
        icon="i-lucide-user-x"
      >
        <template #actions>
          <UButton to="/admin/staff" color="primary" icon="i-lucide-arrow-left">
            {{ t("admin.staff.backToStaff") }}
          </UButton>
        </template>
      </AppEmptyState>
    </div>

    <div v-else-if="member" class="space-y-6">
      <UCard>
        <div
          class="flex flex-col sm:flex-row sm:items-center justify-between gap-4"
        >
          <div class="flex items-center gap-3">
            <div class="p-2 rounded-lg bg-primary/10 text-primary">
              <UIcon name="i-lucide-shield-check" class="size-6" />
            </div>
            <div>
              <div class="flex items-center gap-2 flex-wrap">
                <h1 class="text-xl font-bold tracking-tight">
                  {{ member.displayName || t("admin.staff.unnamed") }}
                </h1>
                <UBadge
                  v-for="r in member.staffRoles || []"
                  :key="r.role"
                  :color="roleColor(r.role)"
                  variant="subtle"
                  size="sm"
                >
                  {{ t(`admin.staff.roleNames.${r.role}`) }}
                </UBadge>
              </div>
              <div class="flex items-center gap-3 text-xs text-muted pt-1">
                <div class="flex items-center gap-1 font-mono">
                  <span>ID:</span>
                  <AppCopyValue :value="member.id" />
                </div>
                <span v-if="member.createdAt">·</span>
                <AppDateTime
                  v-if="member.createdAt"
                  :value="String(member.createdAt)"
                />
              </div>
            </div>
          </div>
        </div>
      </UCard>

      <div class="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <UCard>
          <template #header>
            <h2 class="font-semibold text-base">
              {{ t("admin.staff.profileAndRoles") }}
            </h2>
          </template>

          <form class="space-y-4" @submit.prevent="saveChanges">
            <UFormField :label="t('admin.staff.name')">
              <UInput
                v-model="displayNameInput"
                :placeholder="t('admin.staff.namePlaceholder')"
                :disabled="!canManageStaff"
                class="w-full"
              />
            </UFormField>

            <UFormField :label="t('admin.staff.roles')">
              <div class="flex flex-wrap gap-2 pt-1">
                <UButton
                  v-for="role in ALL_ROLES"
                  :key="role"
                  type="button"
                  size="xs"
                  :disabled="!canManageStaff"
                  :color="
                    selectedRoles.includes(role) ? roleColor(role) : 'neutral'
                  "
                  :variant="selectedRoles.includes(role) ? 'solid' : 'outline'"
                  @click="toggleRole(role)"
                >
                  {{ t(`admin.staff.roleNames.${role}`) }}
                </UButton>
              </div>
              <p class="text-xs text-muted mt-1.5">
                {{ t("admin.staff.rolesHint") }}
              </p>
            </UFormField>

            <div v-if="canManageStaff" class="flex items-center gap-3 pt-2">
              <UButton type="submit" color="primary" :loading="saving">
                {{ t("common.save") }}
              </UButton>
              <span v-if="saveMessage" class="text-xs text-success">
                {{ saveMessage }}
              </span>
              <span v-if="saveError" class="text-xs text-error">
                {{ saveError }}
              </span>
            </div>
          </form>
        </UCard>

        <UCard>
          <template #header>
            <h2 class="font-semibold text-base">
              {{ t("admin.staff.bindings") }}
            </h2>
          </template>

          <div
            v-if="!member.bindings || member.bindings.length === 0"
            class="text-sm text-muted py-4"
          >
            {{ t("admin.staff.noBindings") }}
          </div>
          <div v-else class="divide-y divide-default text-sm">
            <div
              v-for="b in member.bindings"
              :key="b.id"
              class="py-2.5 flex items-center justify-between gap-2"
            >
              <div>
                <div class="font-medium">{{ b.subject || "—" }}</div>
                <div class="text-xs text-muted">{{ b.issuer || "—" }}</div>
              </div>
              <AppDateTime
                v-if="b.createdAt"
                :value="String(b.createdAt)"
                class="text-xs text-muted"
              />
            </div>
          </div>
        </UCard>
      </div>

      <UCard :ui="{ body: 'p-0 overflow-x-auto' }">
        <template #header>
          <div class="flex items-center justify-between gap-4">
            <h2 class="font-semibold text-base">
              {{ t("admin.staff.recentActions") }}
            </h2>
            <UBadge color="neutral" variant="subtle" size="sm">
              {{ member.auditLogs?.length ?? 0 }}
            </UBadge>
          </div>
        </template>

        <div class="overflow-x-auto">
          <table class="w-full text-left text-sm">
            <thead class="bg-muted/40 text-muted font-medium text-xs">
              <tr>
                <th class="px-4 py-3 whitespace-nowrap">
                  {{ t("admin.fields.createdAt") }}
                </th>
                <th class="px-4 py-3 whitespace-nowrap">
                  {{ t("admin.fields.action") }}
                </th>
                <th class="px-4 py-3 whitespace-nowrap">
                  {{ t("admin.audit.target") }}
                </th>
              </tr>
            </thead>
            <tbody class="divide-y divide-default">
              <tr v-if="!member.auditLogs || member.auditLogs.length === 0">
                <td colspan="3" class="px-4 py-6 text-center text-muted">
                  {{ t("admin.staff.noActions") }}
                </td>
              </tr>
              <tr
                v-for="log in member.auditLogs || []"
                :key="log.id"
                class="hover:bg-muted/30 transition-colors"
              >
                <td class="px-4 py-3 whitespace-nowrap text-xs text-muted">
                  <AppDateTime :value="String(log.createdAt)" />
                </td>
                <td class="px-4 py-3 whitespace-nowrap font-medium">
                  {{ actionLabel(log.action) }}
                </td>
                <td class="px-4 py-3">
                  <NuxtLink
                    v-if="log.targetPath"
                    :to="log.targetPath"
                    class="text-primary hover:underline font-medium"
                  >
                    {{ log.targetLabel || log.targetId }}
                  </NuxtLink>
                  <span v-else>{{ log.targetLabel || log.targetId }}</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </UCard>
    </div>
  </div>
</template>
