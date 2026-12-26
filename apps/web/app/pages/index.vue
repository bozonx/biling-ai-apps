<script setup lang="ts">
const { t } = useI18n();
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

const entitlementEntries = computed(() =>
  Object.entries(wallet.entitlements?.entitlements ?? {}),
);

const columns = computed(() => [
  { key: "kind", label: t("operations.kind") },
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
            :loading="wallet.walletLoading || wallet.operationsLoading"
            @click="wallet.refresh()"
          />
        </div>
      </template>
    </AppPageHeader>

    <AppErrorState
      v-if="wallet.walletError"
      :error="wallet.walletError"
      :retrying="wallet.walletLoading"
      @retry="wallet.fetchWallet()"
    />

    <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <AppStatCard
        :label="t('wallet.available')"
        icon="i-lucide-wallet"
        color="primary"
        :loading="!wallet.wallet && wallet.walletLoading"
      >
        <AppCredits :milli="wallet.available" />
      </AppStatCard>
      <AppStatCard
        :label="t('wallet.balance')"
        icon="i-lucide-coins"
        :loading="!wallet.wallet && wallet.walletLoading"
      >
        <AppCredits :milli="wallet.wallet?.balanceMilli" />
      </AppStatCard>
      <AppStatCard
        :label="t('wallet.held')"
        icon="i-lucide-lock"
        color="warning"
        :hint="t('wallet.heldHint')"
        :loading="!wallet.wallet && wallet.walletLoading"
      >
        <AppCredits :milli="wallet.wallet?.heldMilli" />
      </AppStatCard>
      <AppStatCard
        :label="t('wallet.debt')"
        icon="i-lucide-circle-alert"
        color="error"
        :loading="!wallet.wallet && wallet.walletLoading"
      >
        <AppCredits :milli="wallet.wallet?.debtMilli" />
      </AppStatCard>
    </div>

    <div
      v-if="wallet.wallet?.buckets?.length"
      class="grid gap-6 lg:grid-cols-2"
    >
      <AppSection :title="t('dashboard.activeBuckets')">
        <div class="divide-y divide-default text-sm">
          <div
            v-for="bucket in wallet.wallet.buckets"
            :key="bucket.id"
            class="flex items-center justify-between py-2.5"
          >
            <div class="flex items-center gap-2">
              <UBadge color="neutral" variant="subtle" size="xs">
                {{ bucket.kind }}
              </UBadge>
              <span v-if="bucket.expiresAt" class="text-xs text-muted">
                {{ t("dashboard.expiresAt") }}
                <AppDateTime :value="bucket.expiresAt" />
              </span>
            </div>
            <AppCredits :milli="bucket.remainingMilli" class="font-mono" />
          </div>
        </div>
      </AppSection>

      <AppSection :title="t('dashboard.planAndEntitlements')">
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
        <p v-else class="text-sm text-muted">
          {{ t("dashboard.noEntitlements") }}
        </p>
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
          <template #cell-balanceAfterMilli="{ row }">
            <AppCredits :milli="row.balanceAfterMilli" />
          </template>
          <template #cell-createdAt="{ row }"
            ><AppDateTime :value="row.createdAt"
          /></template>
        </AppDataTable>
      </div>
    </AppSection>
  </div>
</template>
