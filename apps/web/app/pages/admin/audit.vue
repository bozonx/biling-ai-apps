<script setup lang="ts">
definePageMeta({ layout: "admin" });

const { t } = useI18n();
const admin = useAdminStore();
const route = useRoute();
const targetId = computed(() =>
  typeof route.query.targetId === "string" ? route.query.targetId : undefined,
);
useHead({ title: () => t("admin.nav.audit") });

const rows = ref<Array<Record<string, any>>>([]);
const loading = ref(false);
const selectedRow = ref<Record<string, any> | null>(null);
const isDetailsOpen = computed({
  get: () => selectedRow.value !== null,
  set: (v: boolean) => {
    if (!v) selectedRow.value = null;
  },
});

async function loadAudit() {
  if (!admin.isAuthenticated) return;
  loading.value = true;
  try {
    rows.value = await admin.fetchAudit(targetId.value);
  } catch {
    rows.value = [];
  } finally {
    loading.value = false;
  }
}

watch(
  [() => admin.isAuthenticated, targetId],
  ([auth]) => {
    if (auth) void loadAudit();
  },
  { immediate: true },
);

function actionLabel(action: string): string {
  return t(localeKeyFor(auditActions, action));
}

function targetTypeLabel(type: string): string {
  return t(localeKeyFor(auditTargets, type));
}

function summarizeAfter(row: Record<string, any>): string {
  const after = row.after as Record<string, unknown> | null | undefined;
  if (!after || typeof after !== "object") return "—";
  const entries = Object.entries(after).filter(([k]) => k !== "id");
  if (entries.length === 0) return "—";
  return entries
    .slice(0, 3)
    .map(([k, v]) => {
      const val = Array.isArray(v) ? v.join(", ") : String(v ?? "—");
      return `${k}: ${val}`;
    })
    .join(" · ");
}

function shortId(id: string): string {
  return id.length > 12 ? `${id.slice(0, 8)}…` : id;
}
</script>

<template>
  <div class="space-y-6">
    <AppPageHeader
      :title="t('admin.nav.audit')"
      :info="t('admin.audit.info')"
    />
    <div v-if="targetId" class="flex items-center gap-2">
      <AppCopyValue :value="targetId" />
      <UButton to="/admin/audit" color="neutral" variant="ghost" size="sm">
        {{ t("admin.lifecycle.allHistory") }}
      </UButton>
    </div>

    <UCard :ui="{ body: 'p-0 overflow-x-auto' }">
      <template #header>
        <div class="flex items-center justify-between gap-4">
          <div class="flex items-center gap-2">
            <h2 class="font-semibold text-base">
              {{ t("admin.nav.audit") }}
            </h2>
            <UBadge color="neutral" variant="subtle" size="sm">
              {{ rows.length }}
            </UBadge>
          </div>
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
                {{ t("admin.fields.actorIdentityId") }}
              </th>
              <th class="px-4 py-3 whitespace-nowrap">
                {{ t("admin.fields.action") }}
              </th>
              <th class="px-4 py-3 whitespace-nowrap">
                {{ t("admin.audit.target") }}
              </th>
              <th class="px-4 py-3 whitespace-nowrap">
                {{ t("admin.fields.after") }}
              </th>
              <th class="px-4 py-3 text-right whitespace-nowrap">
                {{ t("common.actions") }}
              </th>
            </tr>
          </thead>
          <tbody class="divide-y divide-default">
            <tr v-if="!loading && rows.length === 0">
              <td colspan="6" class="px-4 py-8 text-center text-muted">
                {{ t("admin.audit.empty") }}
              </td>
            </tr>
            <tr
              v-for="row in rows"
              :key="row.id"
              class="hover:bg-muted/30 transition-colors"
            >
              <td class="px-4 py-3 whitespace-nowrap text-xs text-muted">
                <AppDateTime :value="String(row.createdAt)" />
              </td>
              <td class="px-4 py-3 whitespace-nowrap">
                <NuxtLink
                  :to="`/admin/staff/${row.actorIdentityId}`"
                  class="font-medium text-primary hover:underline block"
                >
                  {{ row.actorName || shortId(String(row.actorIdentityId)) }}
                </NuxtLink>
                <div
                  v-if="row.actorName"
                  class="text-[11px] text-muted font-mono"
                >
                  {{ shortId(String(row.actorIdentityId)) }}
                </div>
              </td>
              <td class="px-4 py-3 whitespace-nowrap">
                <UBadge color="neutral" variant="subtle" size="xs">
                  {{ actionLabel(String(row.action)) }}
                </UBadge>
              </td>
              <td class="px-4 py-3">
                <div class="flex items-center gap-2 flex-wrap">
                  <UBadge color="neutral" variant="outline" size="xs">
                    {{
                      targetTypeLabel(
                        String(row.resolvedTargetType || row.targetType),
                      )
                    }}
                  </UBadge>
                  <NuxtLink
                    v-if="row.targetPath"
                    :to="row.targetPath"
                    class="font-medium text-primary hover:underline"
                  >
                    {{ row.targetLabel || shortId(String(row.targetId)) }}
                  </NuxtLink>
                  <span v-else class="font-medium">
                    {{ row.targetLabel || shortId(String(row.targetId)) }}
                  </span>
                </div>
              </td>
              <td class="px-4 py-3 text-xs text-muted max-w-xs truncate">
                {{ summarizeAfter(row) }}
              </td>
              <td class="px-4 py-3 text-right whitespace-nowrap">
                <UButton
                  color="neutral"
                  variant="ghost"
                  size="xs"
                  icon="i-lucide-eye"
                  @click="selectedRow = row"
                >
                  {{ t("admin.audit.details") }}
                </UButton>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </UCard>

    <UModal
      v-model:open="isDetailsOpen"
      :title="selectedRow ? actionLabel(String(selectedRow.action)) : ''"
    >
      <template #body>
        <div v-if="selectedRow" class="space-y-4 text-sm">
          <div class="grid grid-cols-2 gap-3 text-xs">
            <div>
              <div class="text-muted">{{ t("admin.fields.createdAt") }}</div>
              <div class="font-medium mt-0.5">
                <AppDateTime :value="String(selectedRow.createdAt)" />
              </div>
            </div>
            <div>
              <div class="text-muted">
                {{ t("admin.fields.actorIdentityId") }}
              </div>
              <div class="font-medium mt-0.5">
                <NuxtLink
                  :to="`/admin/staff/${selectedRow.actorIdentityId}`"
                  class="text-primary hover:underline"
                >
                  {{ selectedRow.actorName || selectedRow.actorIdentityId }}
                </NuxtLink>
              </div>
            </div>
            <div>
              <div class="text-muted">{{ t("admin.fields.targetType") }}</div>
              <div class="font-medium mt-0.5">
                {{
                  targetTypeLabel(
                    String(
                      selectedRow.resolvedTargetType || selectedRow.targetType,
                    ),
                  )
                }}
              </div>
            </div>
            <div>
              <div class="text-muted">{{ t("admin.fields.targetId") }}</div>
              <div class="font-mono mt-0.5 break-all">
                {{ selectedRow.targetId }}
              </div>
            </div>
          </div>

          <div v-if="selectedRow.before">
            <div class="text-xs text-muted mb-1">
              {{ t("admin.audit.before") }}
            </div>
            <pre
              class="p-3 rounded-md bg-muted/40 text-xs font-mono overflow-x-auto"
              >{{ JSON.stringify(selectedRow.before, null, 2) }}</pre>
          </div>

          <div v-if="selectedRow.after">
            <div class="text-xs text-muted mb-1">
              {{ t("admin.fields.after") }}
            </div>
            <pre
              class="p-3 rounded-md bg-muted/40 text-xs font-mono overflow-x-auto"
              >{{ JSON.stringify(selectedRow.after, null, 2) }}</pre>
          </div>
        </div>
      </template>
    </UModal>
  </div>
</template>
