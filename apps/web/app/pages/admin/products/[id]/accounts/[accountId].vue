<script setup lang="ts">
import { errorMessageKey } from "~/utils/api-error";

definePageMeta({ layout: "admin" });

const { t } = useI18n();
const route = useRoute();
const admin = useAdminStore();
const { product, productPlans } = useAdminProduct();

const accountId = computed(() => String(route.params.accountId || ""));
const account = ref<Record<string, any> | null>(null);
const loading = ref(false);
const canWriteCustomers = computed(() => admin.can("customers:write"));
const canViewAnalytics = computed(() => admin.can("analytics:read"));

const accountUsageRows = ref<Array<Record<string, any>>>([]);
const accountUsageLoading = ref(false);
const selectedUsageEvent = ref<Record<string, any> | null>(null);
const isUsageDetailOpen = ref(false);

function openUsageDetail(row: Record<string, any>) {
  selectedUsageEvent.value = row;
  isUsageDetailOpen.value = true;
}

async function loadAccountUsage() {
  if (
    !admin.isAuthenticated ||
    !accountId.value ||
    !product.value?.id ||
    !canViewAnalytics.value
  ) {
    return;
  }
  accountUsageLoading.value = true;
  try {
    accountUsageRows.value = await admin.fetchUsage({
      productId: String(product.value.id),
      accountId: accountId.value,
      limit: 15,
    });
  } catch {
    accountUsageRows.value = [];
  } finally {
    accountUsageLoading.value = false;
  }
}

const isGrantModalOpen = ref(false);

const isPlanGrantModalOpen = ref(false);
const planGrantSaving = ref(false);
const planGrantError = ref<string | null>(null);
const planGrantForm = reactive({
  selectionId: "",
  source: "manual",
  reason: "",
});

const isEntitlementModalOpen = ref(false);
const entitlementSaving = ref(false);
const entitlementForm = reactive({
  key: "",
  value: "true",
  reason: "",
});

useHead({
  title: () =>
    account.value?.email && product.value
      ? `${account.value.email} · ${product.value.name}`
      : t("admin.nav.product.accounts"),
});

const planGrantSourceItems = computed(() => [
  { value: "manual", label: t("admin.accounts.grantSources.manual") },
  { value: "beta", label: t("admin.accounts.grantSources.beta") },
  { value: "promo", label: t("admin.accounts.grantSources.promo") },
  { value: "referral", label: t("admin.accounts.grantSources.referral") },
  { value: "default", label: t("admin.accounts.grantSources.default") },
]);

const planGrantItems = computed(() => {
  const plans = new Map(
    productPlans.value.map((plan) => [String(plan.id), plan]),
  );
  if (planGrantForm.source === "default") {
    return productPlans.value.map((plan) => ({
      label: String(plan.name || plan.code),
      value: String(plan.id),
    }));
  }
  const versions = (admin.catalog.versions ?? []) as Array<Record<string, any>>;
  return versions.flatMap((version) => {
    const plan = plans.get(String(version.planId));
    if (!plan || !version.publishedAt || version.revokedAt) return [];
    return [
      {
        label: `${plan.name || plan.code} v${version.version}`,
        value: String(version.id),
      },
    ];
  });
});

const canSubmitPlanGrant = computed(() =>
  planGrantItems.value.some((item) => item.value === planGrantForm.selectionId),
);

function openPlanGrantModal() {
  planGrantForm.selectionId = "";
  planGrantError.value = null;
  isPlanGrantModalOpen.value = true;
}

const accountUsageColumns = [
  "occurredAt",
  "status",
  "provider",
  "model",
  "inputTokens",
  "outputTokens",
  "creditsChargedMilli",
  "costNanos",
];

const productWallet = computed(() => {
  if (!product.value?.id || !Array.isArray(account.value?.wallets)) return null;
  return (
    account.value.wallets.find(
      (w: Record<string, any>) => w.productId === product.value?.id,
    ) ?? null
  );
});

const productBuckets = computed(() => {
  if (!product.value?.id || !Array.isArray(account.value?.buckets)) return [];
  return account.value.buckets.filter(
    (b: Record<string, any>) => b.productId === product.value?.id,
  );
});

const productPlanGrants = computed(() => {
  if (!product.value?.id || !Array.isArray(account.value?.planGrants))
    return [];
  return account.value.planGrants.filter(
    (g: Record<string, any>) => g.productId === product.value?.id,
  );
});

const productEntitlementOverrides = computed(() => {
  if (
    !product.value?.id ||
    !Array.isArray(account.value?.entitlementOverrides)
  ) {
    return [];
  }
  return account.value.entitlementOverrides.filter(
    (ov: Record<string, any>) => ov.productId === product.value?.id,
  );
});

const productOperations = computed(() => {
  if (!product.value?.id || !Array.isArray(account.value?.operations))
    return [];
  return account.value.operations.filter(
    (op: Record<string, any>) => op.productId === product.value?.id,
  );
});

async function loadAccount() {
  if (!admin.isAuthenticated || !accountId.value) return;
  loading.value = true;
  try {
    account.value = await admin.fetchAccountDetail(accountId.value);
    void loadAccountUsage();
  } catch {
    account.value = null;
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  if (admin.isAuthenticated) void loadAccount();
});

watch(
  [() => admin.isAuthenticated, () => accountId.value, () => product.value?.id],
  ([auth]) => {
    if (auth) void loadAccount();
  },
);

async function submitPlanGrant() {
  if (!product.value?.id || !canSubmitPlanGrant.value) return;
  planGrantSaving.value = true;
  planGrantError.value = null;
  try {
    await admin.createPlanGrant(accountId.value, {
      productId: String(product.value.id),
      ...(planGrantForm.source === "default"
        ? { planId: planGrantForm.selectionId }
        : { planVersionId: planGrantForm.selectionId }),
      source: planGrantForm.source,
      reason: planGrantForm.reason.trim() || null,
    });
    isPlanGrantModalOpen.value = false;
    planGrantForm.reason = "";
    await loadAccount();
  } catch (err) {
    planGrantError.value = t(errorMessageKey(err));
  } finally {
    planGrantSaving.value = false;
  }
}

const pendingRevokeGrantId = ref<string | null>(null);
const isRevokeGrantConfirmOpen = computed({
  get: () => Boolean(pendingRevokeGrantId.value),
  set: (v) => {
    if (!v) pendingRevokeGrantId.value = null;
  },
});
const isRevokingGrant = ref(false);

function revokeGrant(grantId: string) {
  pendingRevokeGrantId.value = grantId;
}

async function confirmRevokeGrant() {
  if (!pendingRevokeGrantId.value) return;
  isRevokingGrant.value = true;
  try {
    await admin.revokePlanGrant(accountId.value, pendingRevokeGrantId.value);
    pendingRevokeGrantId.value = null;
    await loadAccount();
  } finally {
    isRevokingGrant.value = false;
  }
}

function parseOverrideValue(raw: string): boolean | number | string {
  const trimmed = raw.trim();
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);
  return trimmed;
}

async function submitEntitlementOverride() {
  if (
    !product.value?.id ||
    !entitlementForm.key.trim() ||
    !entitlementForm.reason.trim()
  )
    return;
  entitlementSaving.value = true;
  try {
    await admin.createEntitlementOverride(accountId.value, {
      productId: String(product.value.id),
      key: entitlementForm.key.trim(),
      value: parseOverrideValue(entitlementForm.value),
      reason: entitlementForm.reason.trim(),
    });
    isEntitlementModalOpen.value = false;
    entitlementForm.key = "";
    entitlementForm.reason = "";
    await loadAccount();
  } finally {
    entitlementSaving.value = false;
  }
}

const pendingRevokeOverrideId = ref<string | null>(null);
const isRevokeOverrideConfirmOpen = computed({
  get: () => Boolean(pendingRevokeOverrideId.value),
  set: (v) => {
    if (!v) pendingRevokeOverrideId.value = null;
  },
});
const isRevokingOverride = ref(false);

function revokeOverride(overrideId: string) {
  pendingRevokeOverrideId.value = overrideId;
}

async function confirmRevokeOverride() {
  if (!pendingRevokeOverrideId.value) return;
  isRevokingOverride.value = true;
  try {
    await admin.revokeEntitlementOverride(
      accountId.value,
      pendingRevokeOverrideId.value,
    );
    pendingRevokeOverrideId.value = null;
    await loadAccount();
  } finally {
    isRevokingOverride.value = false;
  }
}
</script>

<template>
  <div class="space-y-6">
    <AppBreadcrumb
      v-if="product"
      :back-to="`/admin/products/${product.id}/accounts`"
      :back-label="t('admin.accounts.backToProductAccounts')"
      :current-label="account?.email || accountId"
    />

    <div v-if="!loading && !account" class="py-12">
      <AppEmptyState
        :title="t('admin.accounts.notFound')"
        :description="t('admin.accounts.notFoundDesc')"
        icon="i-lucide-user-x"
      >
        <template #actions>
          <UButton
            v-if="product"
            :to="`/admin/products/${product.id}/accounts`"
            color="primary"
            icon="i-lucide-arrow-left"
          >
            {{ t("admin.accounts.backToProductAccounts") }}
          </UButton>
        </template>
      </AppEmptyState>
    </div>

    <div v-else-if="account && product" class="space-y-6">
      <UCard>
        <div
          class="flex flex-col sm:flex-row sm:items-center justify-between gap-4"
        >
          <div class="flex items-center gap-3">
            <div class="p-2 rounded-lg bg-primary/10 text-primary">
              <UIcon name="i-lucide-user" class="size-6" />
            </div>
            <div>
              <div class="flex flex-wrap items-center gap-2">
                <h1 class="text-xl font-bold tracking-tight">
                  {{
                    account.owner?.displayName ||
                    account.email ||
                    t("admin.accounts.unnamedAccount")
                  }}
                </h1>
                <UBadge
                  :color="
                    account.status === 'active'
                      ? 'success'
                      : account.status === 'suspended'
                        ? 'warning'
                        : 'error'
                  "
                  variant="subtle"
                  size="sm"
                >
                  {{ account.status }}
                </UBadge>
                <UBadge color="neutral" variant="outline" size="sm">
                  {{ product.code }}
                </UBadge>
              </div>
              <div
                class="flex flex-wrap items-center gap-3 text-xs text-muted pt-1"
              >
                <span v-if="account.email">{{ account.email }}</span>
                <div class="flex items-center gap-1 font-mono">
                  <span>ID:</span>
                  <AppCopyValue :value="account.id" />
                </div>
              </div>
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-2">
            <UButton
              v-if="account.status !== 'deleted' && canWriteCustomers"
              color="primary"
              size="sm"
              icon="i-lucide-coins"
              @click="isGrantModalOpen = true"
            >
              {{ t("admin.accounts.grantCredits") }}
            </UButton>
            <UButton
              :to="`/admin/accounts/${account.id}`"
              color="neutral"
              variant="outline"
              size="sm"
              icon="i-lucide-arrow-up-right"
            >
              {{ t("admin.accounts.globalProfile") }}
            </UButton>
          </div>
        </div>
      </UCard>

      <!-- Product Wallet KPIs -->
      <div class="grid gap-4 sm:grid-cols-3">
        <UCard>
          <p class="text-xs font-medium text-muted uppercase tracking-wider">
            {{ t("admin.accounts.balance") }}
          </p>
          <p class="text-2xl font-bold tracking-tight mt-1 font-mono">
            <AppCredits
              v-if="productWallet"
              :milli="productWallet.balanceMilli"
            />
            <span v-else class="text-muted">—</span>
          </p>
        </UCard>
        <UCard>
          <p class="text-xs font-medium text-muted uppercase tracking-wider">
            {{ t("admin.accounts.held") }}
          </p>
          <p class="text-2xl font-bold tracking-tight mt-1 font-mono">
            <AppCredits v-if="productWallet" :milli="productWallet.heldMilli" />
            <span v-else class="text-muted">—</span>
          </p>
        </UCard>
        <UCard>
          <p class="text-xs font-medium text-muted uppercase tracking-wider">
            {{ t("admin.accounts.debt") }}
          </p>
          <p class="text-2xl font-bold tracking-tight mt-1 font-mono">
            <AppCredits v-if="productWallet" :milli="productWallet.debtMilli" />
            <span v-else class="text-muted">—</span>
          </p>
        </UCard>
      </div>

      <!-- Credit Buckets -->
      <UCard :ui="{ body: 'p-0 overflow-x-auto' }">
        <template #header>
          <h2 class="font-semibold text-base">
            {{ t("admin.accounts.buckets") }}
          </h2>
        </template>
        <table class="w-full text-left text-sm">
          <thead class="bg-muted/40 text-muted font-medium text-xs">
            <tr>
              <th class="px-4 py-3">{{ t("admin.fields.kind") }}</th>
              <th class="px-4 py-3">{{ t("admin.accounts.remaining") }}</th>
              <th class="px-4 py-3">{{ t("admin.accounts.granted") }}</th>
              <th class="px-4 py-3">{{ t("admin.accounts.expiresAt") }}</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-default">
            <tr v-if="!productBuckets.length">
              <td colspan="4" class="px-4 py-6 text-center text-muted text-sm">
                {{ t("common.noData") }}
              </td>
            </tr>
            <tr v-for="bucket in productBuckets" :key="bucket.id">
              <td class="px-4 py-2.5 text-xs">
                <UBadge color="neutral" variant="subtle" size="xs">
                  {{ bucket.kind }}
                </UBadge>
              </td>
              <td class="px-4 py-2.5 font-mono text-xs">
                <AppCredits :milli="bucket.remainingMilli" />
              </td>
              <td class="px-4 py-2.5 font-mono text-xs text-muted">
                <AppCredits :milli="bucket.grantedMilli" />
              </td>
              <td class="px-4 py-2.5 text-xs">
                <AppDateTime
                  v-if="bucket.expiresAt"
                  :value="String(bucket.expiresAt)"
                />
                <span v-else class="text-muted">—</span>
              </td>
            </tr>
          </tbody>
        </table>
      </UCard>

      <!-- Plan Grants -->
      <UCard :ui="{ body: 'p-0 overflow-x-auto' }">
        <template #header>
          <div class="flex items-center justify-between gap-2">
            <h2 class="font-semibold text-base">
              {{ t("admin.accounts.planGrants") }}
            </h2>
            <UButton
              v-if="account.status !== 'deleted' && canWriteCustomers"
              size="xs"
              color="primary"
              variant="soft"
              icon="i-lucide-plus"
              @click="openPlanGrantModal"
            >
              {{ t("admin.accounts.addPlanGrant") }}
            </UButton>
          </div>
        </template>
        <table class="w-full text-left text-sm">
          <thead class="bg-muted/40 text-muted font-medium text-xs">
            <tr>
              <th class="px-4 py-3">{{ t("admin.accounts.plan") }}</th>
              <th class="px-4 py-3">{{ t("admin.accounts.source") }}</th>
              <th class="px-4 py-3">{{ t("admin.fields.status") }}</th>
              <th class="w-px px-4 py-3 text-right" />
            </tr>
          </thead>
          <tbody class="divide-y divide-default">
            <tr v-if="!productPlanGrants.length">
              <td colspan="4" class="px-4 py-6 text-center text-muted text-sm">
                {{ t("common.noData") }}
              </td>
            </tr>
            <tr v-for="g in productPlanGrants" :key="g.id">
              <td class="px-4 py-2.5 text-xs font-medium">
                {{
                  g.planVersion?.plan?.name ||
                  g.plan?.name ||
                  g.planVersionId ||
                  "—"
                }}
              </td>
              <td class="px-4 py-2.5 text-xs">{{ g.source }}</td>
              <td class="px-4 py-2.5 text-xs">
                <UBadge
                  :color="g.status === 'active' ? 'success' : 'neutral'"
                  variant="subtle"
                  size="xs"
                >
                  {{ g.status }}
                </UBadge>
              </td>
              <td class="px-4 py-2.5 text-right">
                <UButton
                  v-if="g.status === 'active' && canWriteCustomers"
                  size="xs"
                  color="error"
                  variant="ghost"
                  @click="revokeGrant(g.id)"
                >
                  {{ t("admin.accounts.revoke") }}
                </UButton>
              </td>
            </tr>
          </tbody>
        </table>
      </UCard>

      <!-- Entitlement Overrides -->
      <UCard :ui="{ body: 'p-0 overflow-x-auto' }">
        <template #header>
          <div class="flex items-center justify-between gap-2">
            <h2 class="font-semibold text-base">
              {{ t("admin.accounts.entitlementOverrides") }}
            </h2>
            <UButton
              v-if="account.status !== 'deleted' && canWriteCustomers"
              size="xs"
              color="primary"
              variant="soft"
              icon="i-lucide-plus"
              @click="isEntitlementModalOpen = true"
            >
              {{ t("admin.accounts.addOverride") }}
            </UButton>
          </div>
        </template>
        <table class="w-full text-left text-sm">
          <thead class="bg-muted/40 text-muted font-medium text-xs">
            <tr>
              <th class="px-4 py-3">{{ t("admin.fields.key") }}</th>
              <th class="px-4 py-3">{{ t("admin.accounts.value") }}</th>
              <th class="px-4 py-3">{{ t("admin.accounts.reason") }}</th>
              <th class="w-px px-4 py-3 text-right" />
            </tr>
          </thead>
          <tbody class="divide-y divide-default">
            <tr v-if="!productEntitlementOverrides.length">
              <td colspan="4" class="px-4 py-6 text-center text-muted text-sm">
                {{ t("common.noData") }}
              </td>
            </tr>
            <tr v-for="ov in productEntitlementOverrides" :key="ov.id">
              <td class="px-4 py-2.5 font-mono text-xs">{{ ov.key }}</td>
              <td class="px-4 py-2.5 font-mono text-xs">
                {{ JSON.stringify(ov.value) }}
              </td>
              <td class="px-4 py-2.5 text-xs text-muted">{{ ov.reason }}</td>
              <td class="px-4 py-2.5 text-right">
                <UBadge
                  v-if="ov.revokedAt"
                  color="neutral"
                  variant="subtle"
                  size="xs"
                >
                  {{ t("admin.accounts.revoked") }}
                </UBadge>
                <UButton
                  v-else-if="canWriteCustomers"
                  size="xs"
                  color="error"
                  variant="ghost"
                  @click="revokeOverride(ov.id)"
                >
                  {{ t("admin.accounts.revoke") }}
                </UButton>
              </td>
            </tr>
          </tbody>
        </table>
      </UCard>

      <!-- Recent Credit Operations -->
      <UCard :ui="{ body: 'p-0 overflow-x-auto' }">
        <template #header>
          <h2 class="font-semibold text-base">
            {{ t("admin.accounts.operations") }}
          </h2>
        </template>
        <table class="w-full text-left text-sm">
          <thead class="bg-muted/40 text-muted font-medium text-xs">
            <tr>
              <th class="px-4 py-3">{{ t("admin.fields.createdAt") }}</th>
              <th class="px-4 py-3">{{ t("admin.fields.kind") }}</th>
              <th class="px-4 py-3">{{ t("admin.accounts.balanceAfter") }}</th>
              <th class="px-4 py-3">{{ t("admin.accounts.operationKey") }}</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-default">
            <tr v-if="!productOperations.length">
              <td colspan="4" class="px-4 py-6 text-center text-muted text-sm">
                {{ t("common.noData") }}
              </td>
            </tr>
            <tr v-for="op in productOperations" :key="op.id">
              <td class="px-4 py-2.5 text-xs whitespace-nowrap">
                <AppDateTime :value="String(op.createdAt)" />
              </td>
              <td class="px-4 py-2.5 text-xs">
                <UBadge color="neutral" variant="subtle" size="xs">
                  {{ op.kind }}
                </UBadge>
              </td>
              <td class="px-4 py-2.5 font-mono text-xs">
                <AppCredits :milli="op.balanceAfterMilli" />
              </td>
              <td class="px-4 py-2.5 font-mono text-xs text-muted">
                {{ op.operationKey }}
              </td>
            </tr>
          </tbody>
        </table>
      </UCard>

      <!-- Request Usage History -->
      <AdminDataTable
        v-if="canViewAnalytics"
        section="usage"
        :title="t('admin.accounts.recentRequests')"
        :rows="accountUsageRows"
        :columns="accountUsageColumns"
        :can-create="false"
        :can-edit="false"
        :can-delete="false"
      >
        <template #actions>
          <UButton
            :to="{
              path: `/admin/products/${product.id}/analytics`,
              query: { tab: 'usage', accountId },
            }"
            size="xs"
            variant="soft"
            trailing-icon="i-lucide-arrow-right"
            :label="t('admin.accounts.allUsage')"
          />
          <UButton
            color="neutral"
            variant="ghost"
            size="xs"
            icon="i-lucide-refresh-cw"
            :loading="accountUsageLoading"
            @click="loadAccountUsage"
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

      <AdminUsageDetailModal
        v-model:open="isUsageDetailOpen"
        :event="selectedUsageEvent"
      />

      <AdminGrantCreditsModal
        v-model:open="isGrantModalOpen"
        :account-id="account.id"
        :account-label="account.email || account.id"
        :locked-product-id="String(product.id)"
        @success="loadAccount"
      />

      <AppModal
        v-model:open="isPlanGrantModalOpen"
        :title="t('admin.accounts.addPlanGrant')"
      >
        <form class="space-y-4" @submit.prevent="submitPlanGrant">
          <UAlert
            v-if="planGrantError"
            color="error"
            variant="subtle"
            :title="planGrantError"
          />
          <UFormField :label="t('admin.accounts.source')" required>
            <USelect
              v-model="planGrantForm.source"
              :items="planGrantSourceItems"
              class="w-full"
            />
          </UFormField>
          <UFormField :label="t('admin.accounts.plan')" required>
            <USelect
              v-model="planGrantForm.selectionId"
              :items="planGrantItems"
              :placeholder="
                planGrantItems.length
                  ? t('admin.selectPlaceholder')
                  : t('common.noData')
              "
              :disabled="!planGrantItems.length"
              class="w-full"
            />
          </UFormField>
          <UFormField :label="t('admin.accounts.reason')">
            <UInput v-model="planGrantForm.reason" class="w-full" />
          </UFormField>
          <div class="flex justify-end gap-2 pt-2">
            <UButton
              color="neutral"
              variant="ghost"
              @click="isPlanGrantModalOpen = false"
            >
              {{ t("common.cancel") }}
            </UButton>
            <UButton
              type="submit"
              color="primary"
              :loading="planGrantSaving"
              :disabled="!canSubmitPlanGrant"
            >
              {{ t("common.create") }}
            </UButton>
          </div>
        </form>
      </AppModal>

      <AppModal
        v-model:open="isEntitlementModalOpen"
        :title="t('admin.accounts.addOverride')"
      >
        <form class="space-y-4" @submit.prevent="submitEntitlementOverride">
          <UFormField :label="t('admin.fields.key')" required>
            <UInput
              v-model="entitlementForm.key"
              placeholder="ai.enabled"
              class="w-full"
            />
          </UFormField>
          <UFormField :label="t('admin.accounts.value')">
            <UInput v-model="entitlementForm.value" class="w-full" />
          </UFormField>
          <UFormField :label="t('admin.accounts.reason')" required>
            <UInput v-model="entitlementForm.reason" class="w-full" />
          </UFormField>
          <div class="flex justify-end gap-2 pt-2">
            <UButton
              color="neutral"
              variant="ghost"
              @click="isEntitlementModalOpen = false"
            >
              {{ t("common.cancel") }}
            </UButton>
            <UButton type="submit" color="primary" :loading="entitlementSaving">
              {{ t("common.create") }}
            </UButton>
          </div>
        </form>
      </AppModal>

      <AppConfirmModal
        v-model:open="isRevokeGrantConfirmOpen"
        :title="t('admin.accounts.revokeGrantTitle')"
        :description="t('admin.accounts.revokeGrantConfirm')"
        :confirm-text="t('admin.accounts.revoke')"
        color="error"
        :loading="isRevokingGrant"
        @confirm="confirmRevokeGrant"
      />

      <AppConfirmModal
        v-model:open="isRevokeOverrideConfirmOpen"
        :title="t('admin.accounts.revokeOverrideTitle')"
        :description="t('admin.accounts.revokeOverrideConfirm')"
        :confirm-text="t('admin.accounts.revoke')"
        color="error"
        :loading="isRevokingOverride"
        @confirm="confirmRevokeOverride"
      />
    </div>
  </div>
</template>
