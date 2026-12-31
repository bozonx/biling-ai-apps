<script setup lang="ts">
const { t, locale } = useI18n();
const wallet = useWalletStore();
const {
  productCode,
  productName,
  productDescription,
  productDocsUrl,
  syncWalletProduct,
} = useProductContext();

useHead({
  title: () =>
    t("dashboard.pageTitle", {
      product: productName.value,
    }),
});

watch(
  productCode,
  (code) => {
    if (!code) return;
    syncWalletProduct();
    void wallet.refresh();
  },
  { immediate: true },
);

const isProductNotFound = computed(
  () => toApiError(wallet.walletError).code === "PRODUCT_NOT_FOUND",
);

const hasDebt = computed(
  () => wallet.wallet != null && BigInt(wallet.wallet.debtMilli) > 0n,
);

const nextExpiringBucket = computed(() => {
  const buckets = wallet.wallet?.buckets ?? [];
  return buckets.find((b) => b.expiresAt != null) ?? null;
});

const entitlementEntries = computed(() =>
  Object.entries(wallet.entitlements?.entitlements ?? {}),
);

const activeSubscriptions = computed(
  () => wallet.entitlements?.subscriptions ?? [],
);

const visiblePlanGrants = computed(() => {
  const grants = wallet.entitlements?.planGrants ?? [];
  const hasHigherBasePlan =
    activeSubscriptions.value.some(
      (s) => s.planKind === "base" || s.planKind === "bundle",
    ) ||
    grants.some(
      (g) =>
        g.source !== "default" &&
        (g.planKind === "base" || g.planKind === "bundle"),
    );
  return hasHigherBasePlan
    ? grants.filter((g) => g.source !== "default")
    : grants;
});

const productNames = computed(() => wallet.entitlements?.productNames ?? {});

const hasPlanOrEntitlements = computed(
  () =>
    activeSubscriptions.value.length > 0 ||
    visiblePlanGrants.value.length > 0 ||
    entitlementEntries.value.length > 0,
);

function bucketPercent(remainingMilli: string, grantedMilli: string): number {
  const granted = BigInt(grantedMilli);
  if (granted <= 0n) return 0;
  const remaining = BigInt(remainingMilli);
  const pct = Number((remaining * 1000n) / granted) / 10;
  return Math.min(100, Math.max(0, pct));
}

const operationsLink = computed(() =>
  productCode.value
    ? `/p/${encodeURIComponent(productCode.value)}/operations`
    : "/",
);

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
  <AppEmptyState
    v-if="isProductNotFound"
    icon="i-lucide-package-x"
    :title="t('products.notFoundTitle')"
    :description="t('products.notFoundDescription')"
  >
    <UButton
      to="/"
      color="primary"
      icon="i-lucide-arrow-left"
      :label="t('products.backToProducts')"
    />
  </AppEmptyState>

  <div v-else class="space-y-6">
    <AppPageHeader
      :title="t('dashboard.titleForProduct', { product: productName })"
      :description="productDescription || t('dashboard.description')"
    >
      <template #actions>
        <UButton
          v-if="productDocsUrl"
          :to="productDocsUrl"
          target="_blank"
          rel="noopener noreferrer"
          icon="i-lucide-book-open"
          color="neutral"
          variant="outline"
          :label="t('products.docs')"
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
        :loading="!wallet.wallet && wallet.walletLoading"
      >
        <AppCreditsBar
          v-if="wallet.wallet"
          class="pt-1"
          :balance-milli="wallet.wallet.balanceMilli"
          :held-milli="wallet.wallet.heldMilli"
          :debt-milli="wallet.wallet.debtMilli"
          :plan-quota-milli="wallet.wallet.planQuotaMilli"
          :plan-remaining-milli="wallet.wallet.planRemainingMilli"
          :extra-remaining-milli="wallet.wallet.extraRemainingMilli"
          :extra-granted-milli="wallet.wallet.extraGrantedMilli"
        />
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
      v-if="wallet.wallet?.buckets?.length || hasPlanOrEntitlements"
      class="grid gap-6"
      :class="
        wallet.wallet?.buckets?.length && hasPlanOrEntitlements
          ? 'lg:grid-cols-2'
          : 'lg:grid-cols-1'
      "
    >
      <AppSection
        v-if="wallet.wallet?.buckets?.length"
        :title="t('dashboard.activeBuckets')"
      >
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
        <template v-if="activeSubscriptions.length > 0" #actions>
          <UButton
            to="/account/billing"
            size="sm"
            color="neutral"
            variant="ghost"
            trailing-icon="i-lucide-arrow-right"
            :label="t('dashboard.manageSubscription')"
          />
        </template>

        <div v-if="activeSubscriptions.length > 0" class="space-y-2 pb-3">
          <div
            v-for="sub in activeSubscriptions"
            :key="sub.id"
            class="space-y-1.5 rounded-md border border-default p-3"
          >
            <div class="flex flex-wrap items-center gap-2">
              <UBadge color="primary" variant="subtle">
                {{ sub.planName }}
              </UBadge>
              <UBadge
                v-if="sub.planKind === 'bundle' || sub.productScope.length > 1"
                color="info"
                variant="subtle"
                size="xs"
              >
                {{ t("dashboard.bundleBadge") }}
              </UBadge>
            </div>
            <div
              v-if="sub.planKind === 'bundle' || sub.productScope.length > 1"
              class="flex flex-wrap items-center gap-1.5 text-xs text-muted"
            >
              <span>{{ t("dashboard.includesProducts") }}</span>
              <UBadge
                v-for="code in sub.productScope"
                :key="code"
                :color="code === productCode ? 'primary' : 'neutral'"
                variant="subtle"
                size="xs"
              >
                {{ productDisplayName(code, productNames) }}
              </UBadge>
            </div>
            <div class="text-xs text-muted">
              {{
                sub.cancelAtPeriodEnd
                  ? t("dashboard.cancelsAt")
                  : t("dashboard.renewsAt")
              }}
              <AppDateTime :value="sub.currentPeriodEnd" />
            </div>
          </div>
        </div>

        <div v-if="visiblePlanGrants.length" class="flex flex-wrap gap-2 pb-3">
          <UBadge
            v-for="g in visiblePlanGrants"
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
          :to="operationsLink"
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
