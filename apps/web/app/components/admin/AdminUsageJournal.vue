<script setup lang="ts">
import { errorMessageKey } from "~/utils/api-error";

const props = defineProps<{ productId?: string; accountId?: string }>();

const { t } = useI18n();
const admin = useAdminStore();
const pageSize = 50;
const emptyFilters = {
  accountId: "",
  traceId: "",
  status: "all",
  provider: "",
  model: "",
  from: "",
  to: "",
};
const filters = reactive({ ...emptyFilters });
const appliedFilters = ref({ ...emptyFilters });
const canClear = computed(() =>
  Object.entries(emptyFilters).some(([key, value]) => {
    const field = key as keyof typeof emptyFilters;
    return filters[field] !== value || appliedFilters.value[field] !== value;
  }),
);
const statusItems = computed(() => [
  { value: "all", label: t("admin.usageFilters.allStatuses") },
  { value: "ok", label: t("admin.enums.ok") },
  { value: "error", label: t("admin.enums.error") },
  { value: "partial", label: t("admin.enums.partial") },
]);

const rows = ref<Array<Record<string, unknown>>>([]);
const loading = ref(false);
const error = ref<unknown>(null);
const invalidPeriod = computed(() => {
  const { from, to } = appliedFilters.value;
  return Boolean(from && to && from > to);
});
const hasNext = ref(false);
const page = ref(0);
const cursors = ref<Array<{ before: string; beforeId: string }>>([]);
const selectedEvent = ref<Record<string, unknown> | null>(null);
const detailOpen = ref(false);
const refresh = ref(0);

function utcBoundary(date: string, nextDay = false) {
  const value = new Date(`${date}T00:00:00.000Z`);
  if (nextDay) value.setUTCDate(value.getUTCDate() + 1);
  return value.toISOString();
}

function applyFilters() {
  page.value = 0;
  cursors.value = [];
  appliedFilters.value = { ...filters };
}

function nextPage() {
  const last = rows.value.at(-1);
  if (!last) return;
  cursors.value[page.value] = {
    before: String(last.occurredAt),
    beforeId: String(last.id),
  };
  page.value++;
}

watch(
  [() => props.productId, () => props.accountId],
  ([, accountId]) => {
    filters.accountId = accountId ?? "";
    applyFilters();
  },
  { immediate: true },
);

watch(
  [
    () => props.productId,
    () => admin.isAuthenticated && admin.can("analytics:read"),
    appliedFilters,
    page,
    refresh,
  ],
  async ([productId, canRead, active, pageIndex], _, onCleanup) => {
    rows.value = [];
    hasNext.value = false;
    error.value = null;
    loading.value = false;
    if (!canRead) return;
    if (invalidPeriod.value) return;

    let current = true;
    onCleanup(() => {
      current = false;
    });
    loading.value = true;
    try {
      const events = await admin.fetchUsage({
        productId,
        accountId: active.accountId.trim() || undefined,
        traceId: active.traceId.trim() || undefined,
        provider: active.provider.trim() || undefined,
        model: active.model.trim() || undefined,
        status: active.status === "all" ? undefined : active.status,
        from: active.from ? utcBoundary(active.from) : undefined,
        to: active.to ? utcBoundary(active.to, true) : undefined,
        limit: pageSize + 1,
        ...cursors.value[pageIndex - 1],
      });
      if (current) {
        rows.value = events.slice(0, pageSize);
        hasNext.value = events.length > pageSize;
      }
    } catch (err) {
      if (current) error.value = err;
    } finally {
      if (current) loading.value = false;
    }
  },
  { immediate: true },
);

function openDetail(row: Record<string, unknown>) {
  selectedEvent.value = row;
  detailOpen.value = true;
}
</script>

<template>
  <div class="space-y-3">
    <form class="flex flex-wrap items-end gap-2" @submit.prevent="applyFilters">
      <UFormField :label="t('admin.fields.accountId')">
        <UInput
          v-model="filters.accountId"
          :placeholder="t('admin.usageFilters.accountIdPlaceholder')"
          size="sm"
          class="w-64 font-mono"
        />
      </UFormField>
      <UFormField :label="t('admin.usageFilters.from')">
        <UInput v-model="filters.from" type="date" size="sm" />
      </UFormField>
      <UFormField :label="t('admin.usageFilters.to')">
        <UInput v-model="filters.to" type="date" size="sm" />
      </UFormField>
      <UFormField :label="t('admin.fields.status')">
        <USelect
          v-model="filters.status"
          :items="statusItems"
          size="sm"
          class="min-w-36"
        />
      </UFormField>
      <UFormField :label="t('admin.fields.provider')">
        <UInput v-model="filters.provider" size="sm" class="w-32" />
      </UFormField>
      <UFormField :label="t('admin.fields.model')">
        <UInput v-model="filters.model" size="sm" class="w-44" />
      </UFormField>
      <UFormField :label="t('admin.usageDetail.traceId')">
        <UInput
          v-model="filters.traceId"
          :placeholder="t('admin.usageFilters.traceIdPlaceholder')"
          size="sm"
          class="w-44 font-mono"
        />
      </UFormField>
      <UButton
        type="submit"
        size="sm"
        color="primary"
        variant="soft"
        :loading="loading"
        :label="t('admin.usageFilters.apply')"
      />
      <UButton
        v-if="canClear"
        type="button"
        size="sm"
        color="neutral"
        variant="ghost"
        :label="t('admin.usageFilters.clear')"
        @click="
          Object.assign(filters, emptyFilters);
          applyFilters();
        "
      />
    </form>

    <UAlert
      v-if="invalidPeriod"
      color="error"
      :title="t('admin.usageFilters.invalidPeriod')"
    />
    <UAlert
      v-else-if="error"
      color="error"
      :title="t(errorMessageKey(error))"
    />

    <AdminDataTable
      section="usage"
      :rows="rows"
      :hide-columns="productId ? ['productId'] : undefined"
      :can-create="false"
      :can-edit="false"
      :can-delete="false"
      :aria-busy="loading"
    >
      <template #actions>
        <UButton
          color="neutral"
          variant="ghost"
          size="xs"
          icon="i-lucide-refresh-cw"
          :loading="loading"
          :label="t('common.refresh')"
          @click="refresh++"
        />
      </template>
      <template v-if="productId" #cell-accountId="{ row }">
        <NuxtLink
          :to="`/admin/products/${productId}/accounts/${row.accountId}`"
          :title="String(row.accountId)"
          class="font-mono text-primary hover:underline"
        >
          {{ String(row.accountId).slice(0, 8) }}
        </NuxtLink>
      </template>
      <template #row-actions="{ row }">
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          icon="i-lucide-eye"
          :label="t('admin.usageDetail.open')"
          @click="openDetail(row as Record<string, unknown>)"
        />
      </template>
    </AdminDataTable>

    <div v-if="page > 0 || hasNext" class="flex items-center justify-end gap-2">
      <UButton
        size="sm"
        color="neutral"
        variant="outline"
        icon="i-lucide-chevron-left"
        :aria-label="t('admin.usageFilters.previousPage')"
        :disabled="page === 0 || loading"
        @click="page--"
      />
      <span class="text-sm text-muted" aria-live="polite">
        {{ t("admin.usageFilters.page", { number: page + 1 }) }}
      </span>
      <UButton
        size="sm"
        color="neutral"
        variant="outline"
        icon="i-lucide-chevron-right"
        :aria-label="t('admin.usageFilters.nextPage')"
        :disabled="!hasNext || loading"
        @click="nextPage"
      />
    </div>

    <AdminUsageDetailModal v-model:open="detailOpen" :event="selectedEvent" />
  </div>
</template>
