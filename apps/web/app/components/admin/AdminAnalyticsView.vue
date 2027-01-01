<script setup lang="ts">
import { formatUsdFromNanos } from "~/utils/credits";
import { calcMarginPercent } from "~/utils/markup-helpers";
const props = defineProps<{
  productId?: string;
  title?: string;
}>();

const { t, locale } = useI18n();
const admin = useAdminStore();

const selectedDays = ref(30);
const isScoped = computed(() => Boolean(props.productId));

const products = computed(
  () =>
    (admin.catalog.products as Array<Record<string, any>> | undefined) ?? [],
);

const marginPeriods = computed(() => [
  { days: 7, label: t("admin.productDetail.aiEconomy.periods.7d") },
  { days: 30, label: t("admin.productDetail.aiEconomy.periods.30d") },
  { days: 90, label: t("admin.productDetail.aiEconomy.periods.90d") },
  { days: 0, label: t("admin.productDetail.aiEconomy.periods.all") },
]);
const marginDays = ref(0);
const periodMargins = ref<Array<Record<string, unknown>>>([]);
const marginLoading = ref(false);
const marginError = ref(false);

watch(
  [() => props.productId, marginDays],
  async ([productId, days], _, onCleanup) => {
    periodMargins.value = [];
    marginLoading.value = false;
    marginError.value = false;
    if (!productId || !days) return;

    let current = true;
    onCleanup(() => {
      current = false;
    });
    marginLoading.value = true;
    try {
      const from = new Date(Date.now() - days * 86_400_000).toISOString();
      const rows = await admin.fetchMargin({ productId, from });
      if (current) periodMargins.value = rows;
    } catch {
      if (current) marginError.value = true;
    } finally {
      if (current) marginLoading.value = false;
    }
  },
);

const filteredMargins = computed(() => {
  const list = (admin.catalog.margin ?? []) as Array<Record<string, unknown>>;
  if (!props.productId) return list;
  return marginDays.value
    ? periodMargins.value
    : list.filter((m) => m.productId === props.productId);
});

interface ModelMargin {
  modelId: string | null;
  provider: string;
  model: string;
  requests: number;
  creditsChargedMilli: bigint;
  valueNanos: bigint;
  costNanos: bigint;
  marginNanos: bigint;
}

const modelsById = computed(() => {
  const models = (admin.catalog.aiModels ?? []) as Array<{
    id: string;
    model: string;
    provider: string;
    variant: string;
  }>;
  return new Map(models.map((model) => [model.id, model]));
});

const modelMargins = computed(() => {
  if (!isScoped.value) return [];
  const byModel = new Map<string, ModelMargin>();
  for (const row of filteredMargins.value) {
    const modelId = typeof row.modelId === "string" ? row.modelId : null;
    const catalogModel = modelId ? modelsById.value.get(modelId) : undefined;
    const provider = String(catalogModel?.provider ?? row.provider ?? "");
    const model = String(catalogModel?.model ?? row.model ?? "");
    const key = modelId ?? JSON.stringify([provider, model]);
    const entry = byModel.get(key) ?? {
      modelId,
      provider,
      model,
      requests: 0,
      creditsChargedMilli: 0n,
      valueNanos: 0n,
      costNanos: 0n,
      marginNanos: 0n,
    };
    entry.requests += Number(row.requests ?? 0);
    entry.creditsChargedMilli += BigInt(String(row.creditsChargedMilli ?? "0"));
    entry.valueNanos += BigInt(String(row.valueNanos ?? "0"));
    entry.costNanos += BigInt(String(row.costNanos ?? "0"));
    entry.marginNanos += BigInt(String(row.marginNanos ?? "0"));
    byModel.set(key, entry);
  }
  return [...byModel.values()].map((row) => {
    const percent = calcMarginPercent(
      Number(row.valueNanos),
      Number(row.marginNanos),
    );
    return {
      ...row,
      variant: row.modelId
        ? modelsById.value.get(row.modelId)?.variant
        : undefined,
      creditsChargedMilli: row.creditsChargedMilli.toString(),
      valueNanos: row.valueNanos.toString(),
      costNanos: row.costNanos.toString(),
      marginNanos: row.marginNanos.toString(),
      marginRate:
        percent === null
          ? null
          : new Intl.NumberFormat(locale.value, {
              style: "percent",
              maximumFractionDigits: 1,
            }).format(percent / 100),
    };
  });
});

const usageRows = ref<Array<Record<string, any>>>([]);
const usageLoading = ref(false);
const usageLoadingMore = ref(false);
const usageHasMore = ref(false);
const usageFilterAccountId = ref("");
const usageFilterTraceId = ref("");
const usageLimit = ref(100);
const selectedUsageEvent = ref<Record<string, any> | null>(null);
const isUsageDetailOpen = ref(false);

function openUsageDetail(row: Record<string, any>) {
  selectedUsageEvent.value = row;
  isUsageDetailOpen.value = true;
}

async function loadUsage(append = false) {
  if (!admin.can("analytics:read")) return;
  if (append) {
    usageLoadingMore.value = true;
  } else {
    usageLoading.value = true;
  }
  try {
    const lastRow = append
      ? usageRows.value[usageRows.value.length - 1]
      : undefined;
    const rows = await admin.fetchUsage({
      productId: props.productId,
      accountId: usageFilterAccountId.value.trim() || undefined,
      traceId: usageFilterTraceId.value.trim() || undefined,
      limit: usageLimit.value,
      before: lastRow?.occurredAt ? String(lastRow.occurredAt) : undefined,
    });
    usageHasMore.value = rows.length >= usageLimit.value;
    usageRows.value = append ? [...usageRows.value, ...rows] : rows;
  } catch {
    if (!append) usageRows.value = [];
    usageHasMore.value = false;
  } finally {
    usageLoading.value = false;
    usageLoadingMore.value = false;
  }
}

watch(
  () => props.productId,
  () => {
    if (admin.isAuthenticated) void loadUsage();
  },
);

onMounted(() => {
  if (admin.isAuthenticated) void loadUsage();
});

watch(
  () => admin.isAuthenticated,
  (auth) => {
    if (auth) void loadUsage();
  },
);

const filteredUsage = computed(() => {
  if (!props.productId) return usageRows.value;
  return usageRows.value.filter((u) => u.productId === props.productId);
});

const totalRevenueNanos = computed(() =>
  filteredMargins.value.reduce(
    (acc, row) => acc + Number(row.valueNanos ?? 0),
    0,
  ),
);

const totalCostNanos = computed(() =>
  filteredMargins.value.reduce(
    (acc, row) => acc + Number(row.costNanos ?? 0),
    0,
  ),
);

const totalMarginNanos = computed(() =>
  filteredMargins.value.reduce(
    (acc, row) => acc + Number(row.marginNanos ?? 0),
    0,
  ),
);

const totalRequests = computed(() =>
  filteredMargins.value.reduce(
    (acc, row) => acc + Number(row.requests ?? 0),
    0,
  ),
);

const marginPercent = computed(() => {
  if (totalRevenueNanos.value <= 0) return null;
  return ((totalMarginNanos.value / totalRevenueNanos.value) * 100).toFixed(1);
});

function formatUsdNanos(nanos: number): string {
  const usd = nanos / 1_000_000_000;
  return `$${usd.toFixed(Math.abs(usd) > 0 && Math.abs(usd) < 0.01 ? 4 : 2)}`;
}
</script>

<template>
  <div class="space-y-6">
    <div
      class="flex flex-col sm:flex-row sm:items-center justify-between gap-4"
    >
      <AppPageHeader
        :title="title || t('admin.nav.margins')"
        :info="t('admin.margins.info')"
      />

      <div class="flex flex-wrap items-center gap-2 shrink-0">
        <div
          class="flex items-center gap-0.5 rounded-md border border-default p-0.5"
        >
          <UButton
            v-for="option in [7, 30, 90]"
            :key="option"
            size="xs"
            :color="selectedDays === option ? 'primary' : 'neutral'"
            :variant="selectedDays === option ? 'soft' : 'ghost'"
            :label="t('admin.analytics.days', { count: option })"
            @click="selectedDays = option"
          />
        </div>

        <UButton
          color="neutral"
          variant="ghost"
          size="xs"
          icon="i-lucide-refresh-cw"
          :loading="usageLoading"
          @click="loadUsage(false)"
        />
      </div>
    </div>

    <div class="grid grid-cols-2 lg:grid-cols-4 gap-4">
      <AppStatCard
        :label="t('admin.analytics.revenue')"
        :value="formatUsdNanos(totalRevenueNanos)"
        icon="i-lucide-dollar-sign"
      />
      <AppStatCard
        :label="t('admin.analytics.cost')"
        :value="formatUsdNanos(totalCostNanos)"
        :hint="t('admin.analytics.providerCostHint')"
        icon="i-lucide-cpu"
      />
      <AppStatCard
        :label="t('admin.analytics.margin')"
        :value="formatUsdNanos(totalMarginNanos)"
        :hint="
          marginPercent !== null
            ? t('admin.analytics.marginRate', { rate: marginPercent })
            : undefined
        "
        icon="i-lucide-trending-up"
      />
      <AppStatCard
        :label="t('admin.analytics.requests')"
        :value="new Intl.NumberFormat(locale).format(totalRequests)"
        icon="i-lucide-activity"
      />
    </div>

    <div class="grid grid-cols-1 lg:grid-cols-2 gap-6">
      <AdminUsageTrendChart
        :usage-rows="filteredUsage"
        :days="selectedDays"
        :loading="usageLoading"
      />
      <AdminMarginBreakdownChart
        :margin-rows="filteredMargins"
        :products="products"
        :group-by="isScoped ? 'model' : 'product'"
      />
    </div>

    <div v-if="isScoped" id="model-margins" class="scroll-mt-20 space-y-2">
      <UAlert
        v-if="marginError"
        color="error"
        :title="t('admin.productDetail.aiEconomy.marginLoadError')"
      />
      <AdminDataTable
        section="margin"
        :title="t('admin.productDetail.aiEconomy.modelMargins')"
        :rows="modelMargins"
        :columns="[
          'model',
          'provider',
          'requests',
          'creditsChargedMilli',
          'valueNanos',
          'costNanos',
          'marginNanos',
        ]"
        :can-create="false"
        :can-edit="false"
        :can-delete="false"
        :aria-busy="marginLoading"
      >
        <template #actions>
          <div class="flex flex-wrap items-center gap-1">
            <UButton
              v-for="period in marginPeriods"
              :key="period.days"
              size="xs"
              :color="marginDays === period.days ? 'primary' : 'neutral'"
              :variant="marginDays === period.days ? 'soft' : 'ghost'"
              :aria-pressed="marginDays === period.days"
              @click="marginDays = period.days"
            >
              {{ period.label }}
            </UButton>
            <UIcon
              v-if="marginLoading"
              name="i-lucide-loader-2"
              class="size-4 animate-spin text-muted"
            />
          </div>
        </template>
        <template #cell-model="{ row }">
          <NuxtLink
            v-if="row.modelId && modelsById.has(String(row.modelId))"
            :to="`/admin/models/${row.modelId}`"
            class="font-medium text-primary hover:underline"
          >
            {{ row.model }}
          </NuxtLink>
          <span v-else>{{ row.model || "—" }}</span>
          <div v-if="row.variant" class="text-xs text-muted">
            {{ row.variant }}
          </div>
        </template>
        <template #cell-marginNanos="{ row }">
          <div
            :class="
              Number(row.marginNanos) < 0
                ? 'text-error'
                : Number(row.marginNanos) > 0
                  ? 'text-success'
                  : 'text-muted'
            "
          >
            {{ formatUsdFromNanos(String(row.marginNanos), locale) }}
          </div>
          <div v-if="row.marginRate !== null" class="text-xs text-muted">
            {{ row.marginRate }}
          </div>
        </template>
      </AdminDataTable>
    </div>
    <AdminDataTable
      v-else
      section="margin"
      :rows="filteredMargins"
      :can-create="false"
      :can-edit="false"
      :can-delete="false"
    />

    <div class="space-y-3">
      <form
        class="flex flex-wrap items-end gap-2"
        @submit.prevent="loadUsage(false)"
      >
        <UFormField :label="t('admin.fields.accountId')">
          <UInput
            v-model="usageFilterAccountId"
            :placeholder="t('admin.usageFilters.accountIdPlaceholder')"
            size="xs"
            class="w-60 font-mono"
          />
        </UFormField>
        <UFormField :label="t('admin.usageDetail.traceId')">
          <UInput
            v-model="usageFilterTraceId"
            :placeholder="t('admin.usageFilters.traceIdPlaceholder')"
            size="xs"
            class="w-52 font-mono"
          />
        </UFormField>
        <UButton
          type="submit"
          size="xs"
          color="primary"
          variant="soft"
          :loading="usageLoading"
          :label="t('admin.usageFilters.apply')"
        />
        <UButton
          v-if="usageFilterAccountId || usageFilterTraceId"
          type="button"
          size="xs"
          color="neutral"
          variant="ghost"
          :label="t('admin.usageFilters.clear')"
          @click="
            usageFilterAccountId = '';
            usageFilterTraceId = '';
            loadUsage(false);
          "
        />
      </form>

      <AdminDataTable
        section="usage"
        :rows="filteredUsage"
        :hide-columns="isScoped ? ['productId'] : undefined"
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
            :loading="usageLoading"
            @click="loadUsage(false)"
          >
            {{ t("common.refresh") }}
          </UButton>
        </template>
        <template #row-actions="{ row }">
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-lucide-eye"
            :label="t('admin.usageDetail.open')"
            @click="openUsageDetail(row as Record<string, any>)"
          />
        </template>
      </AdminDataTable>

      <div v-if="usageHasMore" class="flex justify-center">
        <UButton
          size="xs"
          color="neutral"
          variant="outline"
          :loading="usageLoadingMore"
          :label="t('admin.usageFilters.loadMore')"
          @click="loadUsage(true)"
        />
      </div>
    </div>

    <AdminUsageDetailModal
      v-model:open="isUsageDetailOpen"
      :event="selectedUsageEvent"
    />
  </div>
</template>
