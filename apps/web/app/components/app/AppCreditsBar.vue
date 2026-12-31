<script setup lang="ts">
/**
 * Displays credit availability as a progress bar relative to the active plan quota,
 * with a separate badge/row for extra credits (purchased packs, bonuses, etc.).
 */
const props = withDefaults(
  defineProps<{
    balanceMilli: string;
    heldMilli?: string;
    debtMilli?: string;
    planQuotaMilli?: string;
    planRemainingMilli?: string;
    extraRemainingMilli?: string;
    extraGrantedMilli?: string;
    /** Compact layout for product cards on the overview page. */
    compact?: boolean;
  }>(),
  {
    heldMilli: "0",
    debtMilli: "0",
    planQuotaMilli: "0",
    planRemainingMilli: "0",
    extraRemainingMilli: "0",
    extraGrantedMilli: "0",
    compact: false,
  },
);

const { t, locale } = useI18n();

const available = computed(() =>
  BigInt(availableMilli(props.balanceMilli, props.heldMilli)),
);
const debt = computed(() => BigInt(props.debtMilli));
const planQuota = computed(() => BigInt(props.planQuotaMilli));
const planRemaining = computed(() => BigInt(props.planRemainingMilli));
const extraRemaining = computed(() => BigInt(props.extraRemainingMilli));
const extraGranted = computed(() => BigInt(props.extraGrantedMilli));

const hasDebt = computed(() => debt.value > 0n);
const hasPlanQuota = computed(() => planQuota.value > 0n);
const hasExtra = computed(() => extraRemaining.value > 0n);
const isPlanExhausted = computed(
  () => hasPlanQuota.value && planRemaining.value <= 0n,
);

/** Denominator and numerator for the main progress bar. */
const barNumerator = computed(() => {
  if (hasPlanQuota.value) return planRemaining.value;
  if (extraGranted.value > 0n) return extraRemaining.value;
  return available.value;
});

const barDenominator = computed(() => {
  if (hasPlanQuota.value) return planQuota.value;
  if (extraGranted.value > 0n) return extraGranted.value;
  return available.value;
});

const percent = computed(() => {
  if (barDenominator.value <= 0n) return 0;
  const raw = Number((barNumerator.value * 1000n) / barDenominator.value) / 10;
  return Math.min(100, Math.max(0, Math.round(raw)));
});

const barColorClass = computed(() => {
  if (hasDebt.value) return "bg-error";
  if (percent.value === 0) return hasExtra.value ? "bg-muted/40" : "bg-error";
  if (percent.value <= 20) return "bg-warning";
  return "bg-primary";
});

const barLabel = computed(() => {
  if (hasPlanQuota.value) return t("wallet.planQuota");
  if (hasExtra.value) return t("wallet.extraOnlyLabel");
  return t("wallet.available");
});

const tooltipText = computed(() => {
  if (hasPlanQuota.value && hasExtra.value) {
    return t("wallet.exactWithExtra", {
      plan: formatCredits(planRemaining.value.toString(), locale.value),
      quota: formatCredits(planQuota.value.toString(), locale.value),
      extra: formatCredits(extraRemaining.value.toString(), locale.value),
    });
  }
  if (hasPlanQuota.value) {
    return t("wallet.exactPlanRemaining", {
      remaining: formatCredits(planRemaining.value.toString(), locale.value),
      quota: formatCredits(planQuota.value.toString(), locale.value),
    });
  }
  return t("wallet.exactTotalAvailable", {
    available: formatCredits(available.value.toString(), locale.value),
  });
});

const heldHint = computed(() => {
  if (BigInt(props.heldMilli) <= 0n) return null;
  return t("wallet.availableWithHeld", {
    balance: formatCredits(props.balanceMilli, locale.value),
    held: formatCredits(props.heldMilli, locale.value),
  });
});
</script>

<template>
  <UTooltip :text="tooltipText">
    <div class="w-full space-y-2">
      <div class="flex items-center justify-between gap-2">
        <span class="text-xs text-muted">{{ barLabel }}</span>
        <div class="flex items-center gap-1.5">
          <UBadge
            v-if="hasDebt"
            color="error"
            variant="subtle"
            size="xs"
            :label="t('wallet.debtStatus')"
          />
          <UBadge
            v-else-if="hasExtra && hasPlanQuota"
            color="success"
            variant="subtle"
            size="xs"
            :label="
              compact
                ? t('wallet.extraCreditsCompact')
                : t('wallet.extraCreditsBadge')
            "
          />
          <span
            v-if="!hasDebt && barDenominator > 0n"
            class="tabular-nums font-semibold text-highlighted"
            :class="compact ? 'text-sm' : 'text-lg'"
          >
            {{ percent }}%
          </span>
          <span v-else-if="!hasDebt" class="text-xs font-medium text-muted">
            {{ t("wallet.noCreditsAvailable") }}
          </span>
        </div>
      </div>

      <div
        class="w-full overflow-hidden rounded-full bg-elevated"
        :class="compact ? 'h-1.5' : 'h-2'"
        role="progressbar"
        :aria-valuenow="percent"
        aria-valuemin="0"
        aria-valuemax="100"
      >
        <div
          class="h-full rounded-full transition-all"
          :class="barColorClass"
          :style="{ width: `${percent}%` }"
        />
      </div>

      <div
        v-if="!compact || isPlanExhausted"
        class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-muted"
      >
        <span
          v-if="isPlanExhausted && hasExtra"
          class="font-medium text-success"
        >
          {{ t("wallet.extraCreditsActive") }}
        </span>
        <span v-else-if="isPlanExhausted" class="font-medium text-error">
          {{ t("wallet.planQuotaExhausted") }}
        </span>
        <span v-else-if="!compact" class="tabular-nums">
          {{ tooltipText }}
        </span>
        <span v-if="!compact && heldHint" class="tabular-nums">
          {{ heldHint }}
        </span>
      </div>
    </div>
  </UTooltip>
</template>
