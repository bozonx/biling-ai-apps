<script setup lang="ts">
import {
  VisAxis,
  VisGroupedBar,
  VisTooltip,
  VisXYContainer,
} from "@unovis/vue";
import { GroupedBar } from "@unovis/ts";

interface BreakdownDatum {
  index: number;
  label: string;
  revenueUsd: number;
  costUsd: number;
  marginUsd: number;
  requests: number;
}

const props = withDefaults(
  defineProps<{
    marginRows: Array<Record<string, any>>;
    products?: Array<Record<string, any>>;
    groupBy?: "product" | "model";
    title?: string;
  }>(),
  {
    products: () => [],
    groupBy: "product",
    title: undefined,
  },
);

const { t, locale } = useI18n();

const productNameMap = computed(() => {
  const map = new Map<string, string>();
  for (const p of props.products) {
    if (p.id) map.set(p.id, p.name || p.code || p.id);
  }
  return map;
});

const data = computed<BreakdownDatum[]>(() => {
  const buckets = new Map<
    string,
    {
      label: string;
      revenueNanos: number;
      costNanos: number;
      marginNanos: number;
      requests: number;
    }
  >();

  for (const row of props.marginRows) {
    const key =
      props.groupBy === "product"
        ? String(row.productId ?? "unknown")
        : String(row.model || row.modelId || "unknown");
    const label =
      props.groupBy === "product"
        ? (productNameMap.value.get(key) ?? key)
        : row.provider && row.model
          ? `${row.provider}/${row.model}`
          : key;

    const existing = buckets.get(key) ?? {
      label,
      revenueNanos: 0,
      costNanos: 0,
      marginNanos: 0,
      requests: 0,
    };
    existing.revenueNanos += Number(row.valueNanos ?? 0);
    existing.costNanos += Number(row.costNanos ?? 0);
    existing.marginNanos += Number(row.marginNanos ?? 0);
    existing.requests += Number(row.requests ?? 0);
    buckets.set(key, existing);
  }

  return Array.from(buckets.values())
    .sort(
      (a, b) => b.revenueNanos + b.costNanos - (a.revenueNanos + a.costNanos),
    )
    .slice(0, 8)
    .map((item, index) => ({
      index,
      label: item.label,
      revenueUsd: item.revenueNanos / 1_000_000_000,
      costUsd: item.costNanos / 1_000_000_000,
      marginUsd: item.marginNanos / 1_000_000_000,
      requests: item.requests,
    }));
});

const hasActivity = computed(() =>
  data.value.some(
    (d) => d.revenueUsd > 0 || d.costUsd > 0 || d.marginUsd !== 0,
  ),
);

const formatUsd = (val: number) =>
  `$${val.toFixed(Math.abs(val) > 0 && Math.abs(val) < 0.01 ? 4 : 2)}`;

const x = (d: BreakdownDatum) => d.index;
const y = [
  (d: BreakdownDatum) => d.revenueUsd,
  (d: BreakdownDatum) => d.costUsd,
  (d: BreakdownDatum) => Math.max(d.marginUsd, 0),
];
const colors = ["#3b82f6", "#f59e0b", "#10b981"];

const tickValues = computed(() => data.value.map((d) => d.index));

const xTickFormat = (idx: number) => {
  const item = data.value[Math.round(idx)];
  if (!item) return "";
  return item.label.length > 16 ? `${item.label.slice(0, 15)}…` : item.label;
};

const yTickFormat = (val: number) =>
  `$${new Intl.NumberFormat(locale.value, {
    maximumFractionDigits: val < 1 ? 3 : 1,
  }).format(val)}`;

const tooltipTriggers = computed(() => ({
  [GroupedBar.selectors.bar]: (d: BreakdownDatum) => {
    const rev = formatUsd(d.revenueUsd);
    const cost = formatUsd(d.costUsd);
    const margin = formatUsd(d.marginUsd);
    const reqs = t("admin.analytics.requestsCount", { count: d.requests });
    return `<div class="space-y-0.5 text-xs">
      <div class="font-medium">${d.label}</div>
      <div>${t("admin.analytics.revenue")}: <span class="font-mono font-semibold">${rev}</span></div>
      <div>${t("admin.analytics.cost")}: <span class="font-mono font-semibold">${cost}</span></div>
      <div>${t("admin.analytics.margin")}: <span class="font-mono font-semibold">${margin}</span></div>
      <div class="opacity-70">${reqs}</div>
    </div>`;
  },
}));

const sectionTitle = computed(
  () =>
    props.title ??
    (props.groupBy === "product"
      ? t("admin.analytics.breakdownByProduct")
      : t("admin.analytics.breakdownByModel")),
);
</script>

<template>
  <AppSection :title="sectionTitle">
    <template #actions>
      <div class="flex items-center gap-3 text-xs text-muted">
        <span class="inline-flex items-center gap-1.5">
          <span class="size-2 rounded-full bg-blue-500" />
          {{ t("admin.analytics.revenue") }}
        </span>
        <span class="inline-flex items-center gap-1.5">
          <span class="size-2 rounded-full bg-amber-500" />
          {{ t("admin.analytics.cost") }}
        </span>
        <span class="inline-flex items-center gap-1.5">
          <span class="size-2 rounded-full bg-emerald-500" />
          {{ t("admin.analytics.margin") }}
        </span>
      </div>
    </template>

    <div
      v-if="!hasActivity"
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
            :color="colors"
            :rounded-corners="3"
            :bar-padding="0.2"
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
