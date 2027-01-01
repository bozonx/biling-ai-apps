<script setup lang="ts">
import { formatUsdFromNanos } from "~/utils/credits";
import { calcMarginPercent } from "~/utils/markup-helpers";
const props = defineProps<{
  productId?: string;
}>();

const { t, locale } = useI18n();
const admin = useAdminStore();

const selectedDays = ref(30);
const trendRows = ref<Array<Record<string, unknown>>>([]);
const trendLoading = ref(false);
const trendError = ref(false);
const canRead = computed(
  () => admin.isAuthenticated && admin.can("analytics:read"),
);

watch(
  [() => props.productId, selectedDays, canRead],
  async ([productId, days, allowed], _, onCleanup) => {
    trendRows.value = [];
    trendError.value = false;
    trendLoading.value = false;
    if (!allowed) return;

    let current = true;
    onCleanup(() => {
      current = false;
    });
    trendLoading.value = true;
    try {
      const rows = await admin.fetchUsageTrend({ productId, days });
      if (current) trendRows.value = rows;
    } catch {
      if (current) trendError.value = true;
    } finally {
      if (current) trendLoading.value = false;
    }
  },
  { immediate: true },
);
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
const accountMarginRows = ref<Array<Record<string, unknown>>>([]);
const marginLoading = ref(false);
const marginError = ref(false);

watch(
  [() => props.productId, marginDays, canRead],
  async ([productId, days, allowed], _, onCleanup) => {
    periodMargins.value = [];
    marginLoading.value = false;
    marginError.value = false;
    accountMarginRows.value = [];
    if (!productId || !allowed) return;

    let current = true;
    onCleanup(() => {
      current = false;
    });
    marginLoading.value = true;
    try {
      const from = days
        ? new Date(Date.now() - days * 86_400_000).toISOString()
        : undefined;
      const [modelRows, accountRows] = await Promise.all([
        days ? admin.fetchMargin({ productId, from }) : [],
        admin.fetchMargin({ productId, from, groupBy: "account" }),
      ]);
      if (current) {
        periodMargins.value = modelRows;
        accountMarginRows.value = accountRows;
      }
    } catch {
      if (current) marginError.value = true;
    } finally {
      if (current) marginLoading.value = false;
    }
  },
  { immediate: true },
);

const filteredMargins = computed(() => {
  const list = (admin.catalog.margin ?? []) as Array<Record<string, unknown>>;
  if (!props.productId) return list;
  return marginDays.value
    ? periodMargins.value
    : list.filter((m) => m.productId === props.productId);
});

interface MarginTotals {
  requests: number;
  creditsChargedMilli: bigint;
  valueNanos: bigint;
  costNanos: bigint;
  marginNanos: bigint;
}

interface ModelMargin extends MarginTotals {
  modelId: string | null;
  provider: string;
  model: string;
}

function addMarginTotals(entry: MarginTotals, row: Record<string, unknown>) {
  entry.requests += Number(row.requests ?? 0);
  entry.creditsChargedMilli += BigInt(String(row.creditsChargedMilli ?? "0"));
  entry.valueNanos += BigInt(String(row.valueNanos ?? "0"));
  entry.costNanos += BigInt(String(row.costNanos ?? "0"));
  entry.marginNanos += BigInt(String(row.marginNanos ?? "0"));
}

function serializeMarginTotals(totals: MarginTotals) {
  return {
    requests: totals.requests,
    creditsChargedMilli: totals.creditsChargedMilli.toString(),
    valueNanos: totals.valueNanos.toString(),
    costNanos: totals.costNanos.toString(),
    marginNanos: totals.marginNanos.toString(),
  };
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
    addMarginTotals(entry, row);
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
      ...serializeMarginTotals(row),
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

const accountMargins = computed(() => {
  const byAccount = new Map<string, MarginTotals>();
  for (const row of accountMarginRows.value) {
    const accountId = String(row.accountId);
    const totals = byAccount.get(accountId) ?? {
      requests: 0,
      creditsChargedMilli: 0n,
      valueNanos: 0n,
      costNanos: 0n,
      marginNanos: 0n,
    };
    addMarginTotals(totals, row);
    byAccount.set(accountId, totals);
  }
  return [...byAccount]
    .sort(([, a], [, b]) => b.requests - a.requests)
    .map(([accountId, totals]) => ({
      accountId,
      ...serializeMarginTotals(totals),
    }));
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
    <AppPageHeader
      v-if="!isScoped"
      :title="t('admin.nav.margins')"
      :info="t('admin.margins.info')"
    />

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
        :usage-rows="trendRows"
        :days="selectedDays"
        :loading="trendLoading"
      >
        <template #period>
          <UButton
            v-for="option in [7, 30, 90]"
            :key="option"
            size="xs"
            :color="selectedDays === option ? 'primary' : 'neutral'"
            :variant="selectedDays === option ? 'soft' : 'ghost'"
            :aria-pressed="selectedDays === option"
            :label="t('admin.analytics.days', { count: option })"
            @click="selectedDays = option"
          />
        </template>
        <UAlert
          v-if="trendError"
          color="error"
          :title="t('admin.analytics.trendLoadError')"
        />
      </AdminUsageTrendChart>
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

    <AdminDataTable
      v-if="productId"
      section="margin"
      :title="t('admin.analytics.breakdownByAccount')"
      :rows="accountMargins"
      :columns="[
        'accountId',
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
      <template #cell-accountId="{ row }">
        <NuxtLink
          :to="{ query: { tab: 'usage', accountId: String(row.accountId) } }"
          class="font-mono text-primary hover:underline"
        >
          {{ row.accountId }}
        </NuxtLink>
      </template>
    </AdminDataTable>
    <AdminUsageJournal v-else-if="canRead" />
  </div>
</template>
