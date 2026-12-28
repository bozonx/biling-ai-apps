<script setup lang="ts">
const { t, locale } = useI18n();
useHead({ title: () => t("nav.dashboard") });
const auth = useAuthStore();
const wallet = useWalletStore();
onMounted(() => void wallet.refresh());

const productItems = computed(() =>
  (auth.account?.products ?? []).map((p) => ({
    label: `${p.productName} (${p.productCode})`,
    value: p.productId,
  })),
);

const selectedProduct = computed({
  get: () => wallet.activeProductId ?? "",
  set: (val: string) => {
    if (val) wallet.selectProduct(val);
  },
});

const hasDebt = computed(
  () => wallet.wallet != null && BigInt(wallet.wallet.debtMilli) > 0n,
);

const hasHeld = computed(
  () => wallet.wallet != null && BigInt(wallet.wallet.heldMilli) > 0n,
);

const availableHint = computed(() => {
  if (!wallet.wallet || !hasHeld.value) return undefined;
  return t("wallet.availableWithHeld", {
    balance: formatCredits(wallet.wallet.balanceMilli, locale.value),
    held: formatCredits(wallet.wallet.heldMilli, locale.value),
  });
});

const nextExpiringBucket = computed(() => {
  const buckets = wallet.wallet?.buckets ?? [];
  return buckets.find((b) => b.expiresAt != null) ?? null;
});

const entitlementEntries = computed(() =>
  Object.entries(wallet.entitlements?.entitlements ?? {}),
);

const hasPlanOrEntitlements = computed(
  () =>
    (wallet.entitlements?.planGrants?.length ?? 0) > 0 ||
    entitlementEntries.value.length > 0,
);

function bucketPercent(remainingMilli: string, grantedMilli: string): number {
  const granted = BigInt(grantedMilli);
  if (granted <= 0n) return 0;
  const remaining = BigInt(remainingMilli);
  const pct = Number((remaining * 1000n) / granted) / 10;
  return Math.min(100, Math.max(0, pct));
}

const columns = computed(() => [
  { key: "kind", label: t("operations.kind") },
  {
    key: "deltaMilli",
    label: t("operations.amount"),
    align: "right" as const,
  },
  {
    key: "balanceAfterMilli",
    label: t("operations.balanceAfter"),
    align: "right" as const,
  },
  {
    key: "createdAt",
    label: t("operations.createdAt"),
    align: "right" as const,
  },
]);
</script>

<template>
  <div class="space-y-6">
    <AppPageHeader
      :title="t('dashboard.title')"
      :description="t('dashboard.description')"
    >
      <template #actions>
        <div class="flex items-center gap-2">
          <USelect
            v-if="productItems.length > 1"
            v-model="selectedProduct"
            :items="productItems"
            size="sm"
            class="w-48"
          />
          <UButton
            icon="i-lucide-refresh-cw"
            color="neutral"
            variant="outline"
            :label="t('common.refresh')"
            :loading="
              wallet.walletLoading ||
              wallet.operationsLoading ||
              wallet.dailyUsageLoading
            "
            @click="wallet.refresh()"
          />
        </div>
      </template>
    </AppPageHeader>

    <UAlert
      v-if="hasDebt && wallet.wallet"
      color="error"
      variant="subtle"
      icon="i-lucide-circle-alert"
      :title="t('dashboard.debtAlertTitle')"
      :description="
        t('dashboard.debtAlertDescription', {
          amount: formatCredits(wallet.wallet.debtMilli, locale),
        })
      "
    />

    <AppErrorState
      v-if="wallet.walletError"
      :error="wallet.walletError"
      :retrying="wallet.walletLoading"
      @retry="wallet.fetchWallet()"
    />

    <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      <AppStatCard
        :label="t('wallet.available')"
        icon="i-lucide-wallet"
        color="primary"
        :hint="availableHint"
        :loading="!wallet.wallet && wallet.walletLoading"
      >
        <AppCredits :milli="wallet.available" />
      </AppStatCard>

      <AppStatCard
        :label="t('dashboard.spentInPeriod', { count: wallet.dailyUsageDays })"
        icon="i-lucide-trending-down"
        :loading="!wallet.dailyUsage && wallet.dailyUsageLoading"
      >
        <AppCredits :milli="wallet.dailyUsage?.totalSpentMilli ?? '0'" />
      </AppStatCard>

      <AppStatCard
        :label="t('dashboard.nextExpiry')"
        icon="i-lucide-clock"
        :color="nextExpiringBucket ? 'warning' : undefined"
        :loading="!wallet.wallet && wallet.walletLoading"
      >
        <template v-if="nextExpiringBucket">
          <AppCredits :milli="nextExpiringBucket.remainingMilli" />
        </template>
        <span v-else class="text-base font-medium text-muted">
          {{ t("dashboard.noExpiringBuckets") }}
        </span>
        <template v-if="nextExpiringBucket?.expiresAt" #hint>
          {{ t("dashboard.expiresAt") }}
          <AppDateTime :value="nextExpiringBucket.expiresAt" />
        </template>
      </AppStatCard>
    </div>

    <AppUsageBarChart
      :points="wallet.dailyUsage?.points ?? []"
      :total-spent-milli="wallet.dailyUsage?.totalSpentMilli ?? '0'"
      :days="wallet.dailyUsageDays"
      :loading="wallet.dailyUsageLoading"
      @update:days="(days) => wallet.fetchDailyUsage(days)"
    />

    <div
      v-if="wallet.wallet?.buckets?.length"
      class="grid gap-6"
      :class="hasPlanOrEntitlements ? 'lg:grid-cols-2' : 'lg:grid-cols-1'"
    >
      <AppSection :title="t('dashboard.activeBuckets')">
        <div class="divide-y divide-default text-sm">
          <div
            v-for="bucket in wallet.wallet.buckets"
            :key="bucket.id"
            class="space-y-2 py-3 first:pt-0 last:pb-0"
          >
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-2">
                <UBadge color="neutral" variant="subtle" size="xs">
                  {{ bucketKindLabel(bucket.kind) }}
                </UBadge>
                <span v-if="bucket.expiresAt" class="text-xs text-muted">
                  {{ t("dashboard.expiresAt") }}
                  <AppDateTime :value="bucket.expiresAt" />
                </span>
                <span v-else class="text-xs text-muted">
                  {{ t("dashboard.permanentBucket") }}
                </span>
              </div>
              <div class="flex items-baseline gap-1 font-mono text-sm">
                <AppCredits
                  :milli="bucket.remainingMilli"
                  class="font-medium text-highlighted"
                />
                <span class="text-xs text-muted">/</span>
                <AppCredits
                  :milli="bucket.grantedMilli"
                  class="text-xs text-muted"
                />
              </div>
            </div>
            <div class="h-1.5 w-full overflow-hidden rounded-full bg-elevated">
              <div
                class="h-full rounded-full bg-primary transition-all"
                :style="{
                  width: `${bucketPercent(bucket.remainingMilli, bucket.grantedMilli)}%`,
                }"
              />
            </div>
          </div>
        </div>
      </AppSection>

      <AppSection
        v-if="hasPlanOrEntitlements"
        :title="t('dashboard.planAndEntitlements')"
      >
        <div
          v-if="wallet.entitlements?.planGrants?.length"
          class="flex flex-wrap gap-2 pb-3"
        >
          <UBadge
            v-for="g in wallet.entitlements.planGrants"
            :key="g.id"
            color="primary"
            variant="subtle"
          >
            {{ g.planName || g.planCode || g.source }}
          </UBadge>
        </div>
        <div
          v-if="entitlementEntries.length"
          class="divide-y divide-default text-sm"
        >
          <div
            v-for="[key, val] in entitlementEntries"
            :key="key"
            class="flex items-center justify-between py-2"
          >
            <span class="font-mono text-xs text-muted">{{ key }}</span>
            <span class="font-mono text-xs font-medium">{{ String(val) }}</span>
          </div>
        </div>
      </AppSection>
    </div>

    <AppSection :title="t('dashboard.recentOperations')">
      <template #actions>
        <UButton
          to="/operations"
          size="sm"
          color="neutral"
          variant="ghost"
          trailing-icon="i-lucide-arrow-right"
          :label="t('common.viewAll')"
        />
      </template>
      <AppErrorState
        v-if="wallet.operationsError"
        :error="wallet.operationsError"
        :retrying="wallet.operationsLoading"
        @retry="wallet.fetchOperations()"
      />
      <div v-else class="-mx-4 sm:-mx-6">
        <AppDataTable
          :columns="columns"
          :rows="wallet.recentOperations"
          :loading="wallet.operationsLoading"
          :empty-title="t('operations.empty')"
        >
          <template #cell-kind="{ row }">{{
            operationKindLabel(row.kind)
          }}</template>
          <template #cell-deltaMilli="{ row }">
            <AppCredits :milli="row.deltaMilli" signed class="font-medium" />
          </template>
          <template #cell-balanceAfterMilli="{ row }">
            <AppCredits :milli="row.balanceAfterMilli" class="text-muted" />
          </template>
          <template #cell-createdAt="{ row }"
            ><AppDateTime :value="row.createdAt"
          /></template>
        </AppDataTable>
      </div>
    </AppSection>
  </div>
</template>
