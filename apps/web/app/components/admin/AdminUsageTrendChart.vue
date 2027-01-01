<script setup lang="ts">
import {
  VisAxis,
  VisGroupedBar,
  VisTooltip,
  VisXYContainer,
} from "@unovis/vue";
import { GroupedBar } from "@unovis/ts";

interface TrendDatum {
  index: number;
  date: string;
  costUsd: number;
  credits: number;
  requests: number;
}

const props = withDefaults(
  defineProps<{
    usageRows: Array<Record<string, any>>;
    days: number;
    loading?: boolean;
  }>(),
  {
    loading: false,
  },
);

const { t, locale } = useI18n();

const metric = ref<"cost" | "credits">("cost");

const data = computed<TrendDatum[]>(() => {
  const now = new Date();
  const todayUtc = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  );
  const buckets = new Map<
    string,
    { costNanos: number; creditsMilli: number; requests: number }
  >();

  for (let i = props.days - 1; i >= 0; i--) {
    const d = new Date(todayUtc - i * 86_400_000);
    const key = d.toISOString().slice(0, 10);
    buckets.set(key, { costNanos: 0, creditsMilli: 0, requests: 0 });
  }

  for (const row of props.usageRows) {
    const rawDate = row.occurredAt;
    if (typeof rawDate !== "string") continue;
    const key = rawDate.slice(0, 10);
    const bucket = buckets.get(key);
    if (!bucket) continue;
    bucket.costNanos += Number(row.costNanos ?? 0);
    bucket.creditsMilli += Number(row.creditsChargedMilli ?? 0);
    bucket.requests += Number(row.requests ?? 1);
  }

  return Array.from(buckets.entries()).map(([date, val], index) => ({
    index,
    date,
    costUsd: val.costNanos / 1_000_000_000,
    credits: val.creditsMilli / 1000,
    requests: val.requests,
  }));
});

const hasActivity = computed(() =>
  data.value.some((d) => d.requests > 0 || d.costUsd > 0 || d.credits > 0),
);

const formatShortDate = (isoDate: string) => {
  const [y, m, d] = isoDate.split("-").map(Number);
  if (!y || !m || !d) return isoDate;
  return new Intl.DateTimeFormat(locale.value, {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(y, m - 1, d)));
};

const formatUsd = (val: number) =>
  `$${val.toFixed(val > 0 && val < 0.01 ? 4 : 2)}`;

const x = (d: TrendDatum) => d.index;
const y = computed(() =>
  metric.value === "cost"
    ? (d: TrendDatum) => d.costUsd
    : (d: TrendDatum) => d.credits,
);
const color = () => "var(--ui-primary)";

const tickValues = computed(() => {
  const count = data.value.length;
  if (count === 0) return [];
  if (count <= 7) return data.value.map((d) => d.index);
  const step = Math.ceil(count / 6);
  const ticks: number[] = [];
  for (let i = 0; i < count; i += step) ticks.push(i);
  if (ticks[ticks.length - 1] !== count - 1) ticks.push(count - 1);
  return ticks;
});

const xTickFormat = (idx: number) => {
  const item = data.value[Math.round(idx)];
  return item ? formatShortDate(item.date) : "";
};

const yTickFormat = (val: number) => {
  if (metric.value === "cost") {
    return `$${new Intl.NumberFormat(locale.value, {
      maximumFractionDigits: val < 1 ? 3 : 1,
    }).format(val)}`;
  }
  return new Intl.NumberFormat(locale.value, {
    maximumFractionDigits: val < 1 ? 3 : 1,
  }).format(val);
};

const tooltipTriggers = computed(() => ({
  [GroupedBar.selectors.bar]: (d: TrendDatum) => {
    const primaryVal =
      metric.value === "cost"
        ? formatUsd(d.costUsd)
        : new Intl.NumberFormat(locale.value, {
            maximumFractionDigits: 3,
          }).format(d.credits);
    const secondaryLabel =
      metric.value === "cost"
        ? `${t("admin.analytics.credits")}: ${new Intl.NumberFormat(
            locale.value,
            { maximumFractionDigits: 3 },
          ).format(d.credits)}`
        : `${t("admin.analytics.cost")}: ${formatUsd(d.costUsd)}`;
    const reqLabel = t("admin.analytics.requestsCount", {
      count: d.requests,
    });
    return `<div class="space-y-0.5 text-xs">
      <div class="font-medium">${formatShortDate(d.date)}</div>
      <div class="font-mono font-semibold">${primaryVal}</div>
      <div class="opacity-80">${secondaryLabel}</div>
      <div class="opacity-70">${reqLabel}</div>
    </div>`;
  },
}));
</script>

<template>
  <AppSection :title="t('admin.analytics.usageTrendTitle')">
    <template #actions>
      <div class="flex flex-wrap items-center gap-1">
        <slot name="period" />
      </div>
      <div
        class="flex items-center gap-1 rounded-md border border-default p-0.5"
      >
        <UButton
          size="xs"
          :color="metric === 'cost' ? 'primary' : 'neutral'"
          :variant="metric === 'cost' ? 'soft' : 'ghost'"
          :label="t('admin.analytics.cost')"
          @click="metric = 'cost'"
        />
        <UButton
          size="xs"
          :color="metric === 'credits' ? 'primary' : 'neutral'"
          :variant="metric === 'credits' ? 'soft' : 'ghost'"
          :label="t('admin.analytics.credits')"
          @click="metric = 'credits'"
        />
      </div>
    </template>
    <slot />

    <div
      v-if="loading && !usageRows.length"
      class="h-52 animate-pulse rounded-md bg-elevated/60"
    />

    <div
      v-else-if="!hasActivity"
      class="flex h-52 items-center justify-center rounded-md border border-dashed border-default text-sm text-muted"
    >
      {{ t("admin.analytics.empty") }}
    </div>

    <ClientOnly v-else>
      <div class="admin-chart h-52 w-full">
        <VisXYContainer
          :data="data"
          :height="208"
          :padding="{ top: 8, right: 8, bottom: 4, left: 4 }"
        >
          <VisGroupedBar
            :x="x"
            :y="y"
            :color="color"
            :rounded-corners="4"
            :bar-padding="0.25"
          />
          <VisAxis
            type="x"
            :tick-values="tickValues"
            :tick-format="xTickFormat"
            :grid-line="false"
            :domain-line="false"
          />
          <VisAxis
            type="y"
            :num-ticks="4"
            :tick-format="yTickFormat"
            :domain-line="false"
          />
          <VisTooltip :triggers="tooltipTriggers" />
        </VisXYContainer>
      </div>
      <template #fallback>
        <div class="h-52 animate-pulse rounded-md bg-elevated/60" />
      </template>
    </ClientOnly>
  </AppSection>
</template>

<style scoped>
.admin-chart {
  --vis-axis-grid-color: var(--ui-border);
  --vis-axis-tick-color: var(--ui-border);
  --vis-axis-tick-label-color: var(--ui-text-muted);
  --vis-axis-tick-label-font-size: 11px;
  --vis-tooltip-background-color: var(--ui-bg-elevated);
  --vis-tooltip-border-color: var(--ui-border-accented);
  --vis-tooltip-text-color: var(--ui-text-highlighted);
  --vis-tooltip-shadow-color: rgba(0, 0, 0, 0.25);
  --vis-tooltip-padding: 8px 10px;
}
</style>
