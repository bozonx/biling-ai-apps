<script setup lang="ts">
import {
  VisAxis,
  VisGroupedBar,
  VisTooltip,
  VisXYContainer,
} from "@unovis/vue";
import { GroupedBar } from "@unovis/ts";
import type { DailyUsagePoint } from "@billing/contracts";

interface ChartDatum {
  index: number;
  date: string;
  spent: number;
  spentMilli: string;
  operationsCount: number;
}

const props = defineProps<{
  points: DailyUsagePoint[];
  totalSpentMilli: string;
  days: number;
  loading?: boolean;
}>();

const emit = defineEmits<{
  "update:days": [days: number];
}>();

const { t, locale } = useI18n();

const data = computed<ChartDatum[]>(() =>
  props.points.map((point, index) => ({
    index,
    date: point.date,
    spent: Number(BigInt(point.spentMilli)) / 1000,
    spentMilli: point.spentMilli,
    operationsCount: point.operationsCount,
  })),
);

const hasActivity = computed(() =>
  props.points.some((p) => BigInt(p.spentMilli) > 0n),
);

const dailyAverageMilli = computed(() => {
  if (!props.days) return "0";
  return (BigInt(props.totalSpentMilli) / BigInt(props.days)).toString();
});

const formatShortDate = (isoDate: string) => {
  const [y, m, d] = isoDate.split("-").map(Number);
  if (!y || !m || !d) return isoDate;
  return new Intl.DateTimeFormat(locale.value, {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(y, m - 1, d)));
};

const x = (d: ChartDatum) => d.index;
const y = (d: ChartDatum) => d.spent;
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

const yTickFormat = (val: number) =>
  new Intl.NumberFormat(locale.value, {
    maximumFractionDigits: val < 1 ? 3 : 1,
  }).format(val);

const tooltipTriggers = computed(() => ({
  [GroupedBar.selectors.bar]: (d: ChartDatum) => {
    const amount = formatCredits(d.spentMilli, locale.value);
    const opsLabel = t("dashboard.chart.operationsCount", {
      count: d.operationsCount,
    });
    return `<div class="space-y-0.5 text-xs">
      <div class="font-medium">${formatShortDate(d.date)}</div>
      <div class="font-mono font-semibold">${amount}</div>
      <div class="opacity-70">${opsLabel}</div>
    </div>`;
  },
}));
</script>

<template>
  <AppSection :title="t('dashboard.chart.title')">
    <template #actions>
      <div
        class="flex items-center gap-1 rounded-md border border-default p-0.5"
      >
        <UButton
          v-for="option in [7, 30]"
          :key="option"
          size="xs"
          :color="days === option ? 'primary' : 'neutral'"
          :variant="days === option ? 'soft' : 'ghost'"
          :label="t('dashboard.chart.days', { count: option })"
          @click="emit('update:days', option)"
        />
      </div>
    </template>

    <div class="mb-4 flex flex-wrap items-baseline gap-x-6 gap-y-2 text-sm">
      <div>
        <span class="text-muted">{{ t("dashboard.chart.totalSpent") }}:</span>
        <AppCredits
          :milli="totalSpentMilli"
          class="ml-1.5 font-semibold text-highlighted"
        />
      </div>
      <div>
        <span class="text-muted">{{ t("dashboard.chart.dailyAverage") }}:</span>
        <AppCredits
          :milli="dailyAverageMilli"
          class="ml-1.5 font-medium text-default"
        />
      </div>
    </div>

    <div
      v-if="loading && !points.length"
      class="h-48 animate-pulse rounded-md bg-elevated/60"
    />

    <div
      v-else-if="!hasActivity"
      class="flex h-40 items-center justify-center rounded-md border border-dashed border-default text-sm text-muted"
    >
      {{ t("dashboard.chart.empty") }}
    </div>

    <ClientOnly v-else>
      <div class="usage-chart h-48 w-full">
        <VisXYContainer
          :data="data"
          :height="192"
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
        <div class="h-48 animate-pulse rounded-md bg-elevated/60" />
      </template>
    </ClientOnly>
  </AppSection>
</template>

<style scoped>
.usage-chart {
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
