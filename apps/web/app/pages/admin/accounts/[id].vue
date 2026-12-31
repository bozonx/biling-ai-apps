<script setup lang="ts">
definePageMeta({ layout: "admin" });

const { t } = useI18n();
const route = useRoute();
const admin = useAdminStore();

const accountId = computed(() => String(route.params.id || ""));
const account = ref<Record<string, any> | null>(null);
const loading = ref(false);
const isGrantModalOpen = ref(false);
const grantLockedProductId = ref<string | undefined>(undefined);
const canWriteCustomers = computed(() => admin.can("customers:write"));
const canManageStaff = computed(() => admin.can("staff:manage"));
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
  if (!admin.isAuthenticated || !accountId.value || !canViewAnalytics.value) {
    return;
  }
  accountUsageLoading.value = true;
  try {
    accountUsageRows.value = await admin.fetchUsage({
      accountId: accountId.value,
      limit: 50,
    });
  } catch {
    accountUsageRows.value = [];
  } finally {
    accountUsageLoading.value = false;
  }
}

function openGrantModal(productId?: string) {
  grantLockedProductId.value = productId;
  isGrantModalOpen.value = true;
}

const isEditModalOpen = ref(false);
const editSaving = ref(false);
const editError = ref<unknown>(null);
const editForm = reactive({
  status: "active" as "active" | "suspended",
  reviewFlag: false,
  displayName: "",
  email: "",
  country: "",
  locale: "en-US",
});

const isDeleteConfirmOpen = ref(false);
const deleteBusy = ref(false);

const isPlanGrantModalOpen = ref(false);
const planGrantSaving = ref(false);
const planGrantForm = reactive({
  productId: "",
  planVersionId: "",
  source: "manual",
  reason: "",
});

const isEntitlementModalOpen = ref(false);
const entitlementSaving = ref(false);
const entitlementForm = reactive({
  productId: "",
  key: "",
  value: "true",
  reason: "",
});

useHead({
  title: () =>
    account.value?.email
      ? String(account.value.email)
      : `${t("admin.nav.accounts")} (${accountId.value.slice(0, 8)})`,
});

const products = computed(
  () => (admin.catalog.products as Array<Record<string, any>>) ?? [],
);
const planVersions = computed(
  () => (admin.catalog.planVersions as Array<Record<string, any>>) ?? [],
);

const productItems = computed(() =>
  products.value.map((p) => ({
    label: `${p.name} (${p.code})`,
    value: String(p.id),
  })),
);

const planVersionItems = computed(() =>
  planVersions.value.map((v) => ({
    label: `${v.plan?.code ?? v.planId} v${v.version}`,
    value: String(v.id),
  })),
);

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

watch([() => admin.isAuthenticated, () => accountId.value], ([auth]) => {
  if (auth) void loadAccount();
});

function findProductLabel(productId: string): string {
  const p = products.value.find((item) => item.id === productId);
  return p ? `${p.name} (${p.code})` : productId;
}

function openEditModal() {
  if (!account.value) return;
  editForm.status =
    account.value.status === "suspended" ? "suspended" : "active";
  editForm.reviewFlag = Boolean(account.value.reviewFlag);
  editForm.displayName = account.value.owner?.displayName ?? "";
  editForm.email = account.value.email ?? "";
  editForm.country = account.value.country ?? "";
  editForm.locale = account.value.locale ?? "en-US";
  editError.value = null;
  isEditModalOpen.value = true;
}

async function submitEdit() {
  editSaving.value = true;
  editError.value = null;
  try {
    await admin.updateAccount(accountId.value, {
      status: editForm.status,
      reviewFlag: editForm.reviewFlag,
      displayName: editForm.displayName.trim() || null,
      email: editForm.email.trim() || null,
      country: editForm.country.trim() || null,
      locale: editForm.locale,
    });
    isEditModalOpen.value = false;
    await loadAccount();
  } catch (err) {
    editError.value = err;
  } finally {
    editSaving.value = false;
  }
}

async function confirmDelete() {
  deleteBusy.value = true;
  try {
    await admin.deleteAccount(accountId.value);
    isDeleteConfirmOpen.value = false;
    await loadAccount();
  } finally {
    deleteBusy.value = false;
  }
}

async function submitPlanGrant() {
  if (!planGrantForm.productId || !planGrantForm.planVersionId) return;
  planGrantSaving.value = true;
  try {
    await admin.createPlanGrant(accountId.value, {
      productId: planGrantForm.productId,
      planVersionId: planGrantForm.planVersionId,
      source: planGrantForm.source,
      reason: planGrantForm.reason.trim() || null,
    });
    isPlanGrantModalOpen.value = false;
    planGrantForm.reason = "";
    await loadAccount();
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
    !entitlementForm.productId ||
    !entitlementForm.key.trim() ||
    !entitlementForm.reason.trim()
  )
    return;
  entitlementSaving.value = true;
  try {
    await admin.createEntitlementOverride(accountId.value, {
      productId: entitlementForm.productId,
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
      back-to="/admin/accounts"
      :back-label="t('admin.accounts.backToAccounts')"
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
            to="/admin/accounts"
            color="primary"
            icon="i-lucide-arrow-left"
          >
            {{ t("admin.accounts.backToAccounts") }}
          </UButton>
        </template>
      </AppEmptyState>
    </div>

    <div v-else-if="account" class="space-y-6">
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
                  {{ account.kind }}
                </UBadge>
                <UBadge
                  v-if="account.reviewFlag"
                  color="error"
                  variant="subtle"
                  size="sm"
                >
                  {{ t("admin.accounts.reviewFlag") }}
                </UBadge>
              </div>
              <div
                class="flex flex-wrap items-center gap-3 text-xs text-muted pt-1"
              >
                <span v-if="account.email">{{ account.email }}</span>
                <span v-if="account.country">· {{ account.country }}</span>
                <span v-if="account.locale">· {{ account.locale }}</span>
                <span>·</span>
                <div class="flex items-center gap-1 font-mono">
                  <span>ID:</span>
                  <AppCopyValue :value="account.id" />
                </div>
                <span v-if="account.createdAt">·</span>
                <AppDateTime
                  v-if="account.createdAt"
                  :value="String(account.createdAt)"
                />
              </div>
            </div>
          </div>

          <div
            v-if="
              account.status !== 'deleted' &&
              (canWriteCustomers || (canManageStaff && account.ownerIdentityId))
            "
            class="flex flex-wrap items-center gap-2"
          >
            <UButton
              v-if="canManageStaff && account.ownerIdentityId"
              :to="`/admin/staff/${account.ownerIdentityId}`"
              color="neutral"
              variant="outline"
              size="sm"
              icon="i-lucide-shield-check"
            >
              {{ t("admin.staff.manageRoles") }}
            </UButton>
            <UButton
              v-if="canWriteCustomers"
              color="neutral"
              variant="outline"
              size="sm"
              icon="i-lucide-pencil"
              @click="openEditModal"
            >
              {{ t("common.edit") }}
            </UButton>
            <UButton
              color="primary"
              size="sm"
              icon="i-lucide-coins"
              @click="openGrantModal()"
            >
              {{ t("admin.accounts.grantCredits") }}
            </UButton>
            <UButton
              color="error"
              variant="ghost"
              size="sm"
              icon="i-lucide-trash-2"
              @click="isDeleteConfirmOpen = true"
            >
              {{ t("admin.accounts.anonymize") }}
            </UButton>
          </div>
        </div>
      </UCard>

      <!-- Identity & Bindings -->
      <UCard
        v-if="account.owner?.bindings?.length"
        :ui="{ body: 'p-0 overflow-x-auto' }"
      >
        <template #header>
          <h2 class="font-semibold text-base">
            {{ t("admin.accounts.identityBindings") }}
          </h2>
        </template>
        <table class="w-full text-left text-sm">
          <thead class="bg-muted/40 text-muted font-medium text-xs">
            <tr>
              <th class="px-4 py-3">{{ t("admin.accounts.issuer") }}</th>
              <th class="px-4 py-3">{{ t("admin.accounts.subject") }}</th>
              <th class="px-4 py-3">{{ t("admin.fields.createdAt") }}</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-default">
            <tr v-for="b in account.owner.bindings" :key="b.id">
              <td class="px-4 py-2.5 font-mono text-xs">{{ b.issuer }}</td>
              <td class="px-4 py-2.5 font-mono text-xs">{{ b.subject }}</td>
              <td class="px-4 py-2.5 text-xs">
                <AppDateTime :value="String(b.createdAt)" />
              </td>
            </tr>
          </tbody>
        </table>
      </UCard>

      <!-- Wallets -->
      <UCard :ui="{ body: 'p-0 overflow-x-auto' }">
        <template #header>
          <h2 class="font-semibold text-base">
            {{ t("admin.accounts.wallets") }}
          </h2>
        </template>
        <table class="w-full text-left text-sm">
          <thead class="bg-muted/40 text-muted font-medium text-xs">
            <tr>
              <th class="px-4 py-3">{{ t("admin.fields.productId") }}</th>
              <th class="px-4 py-3">{{ t("admin.accounts.balance") }}</th>
              <th class="px-4 py-3">{{ t("admin.accounts.held") }}</th>
              <th class="px-4 py-3">{{ t("admin.accounts.debt") }}</th>
              <th class="w-px px-4 py-3 text-right" />
            </tr>
          </thead>
          <tbody class="divide-y divide-default">
            <tr v-if="!account.wallets?.length">
              <td colspan="5" class="px-4 py-6 text-center text-muted text-sm">
                {{ t("common.noData") }}
              </td>
            </tr>
            <tr v-for="w in account.wallets" :key="w.productId">
              <td class="px-4 py-2.5 text-xs font-medium">
                {{ findProductLabel(w.productId) }}
              </td>
              <td class="px-4 py-2.5 font-mono text-xs">
                <AppCredits :milli="w.balanceMilli" />
              </td>
              <td class="px-4 py-2.5 font-mono text-xs">
                <AppCredits :milli="w.heldMilli" />
              </td>
              <td class="px-4 py-2.5 font-mono text-xs">
                <AppCredits :milli="w.debtMilli" />
              </td>
              <td class="px-4 py-2.5 text-right whitespace-nowrap">
                <div class="inline-flex items-center justify-end gap-1.5">
                  <UButton
                    v-if="account.status !== 'deleted' && canWriteCustomers"
                    size="xs"
                    color="primary"
                    variant="soft"
                    icon="i-lucide-coins"
                    @click="openGrantModal(String(w.productId))"
                  >
                    {{ t("admin.accounts.grantCredits") }}
                  </UButton>
                  <UButton
                    :to="`/admin/products/${w.productId}/accounts/${account.id}`"
                    size="xs"
                    color="neutral"
                    variant="ghost"
                    icon="i-lucide-arrow-up-right"
                  >
                    {{ t("admin.accounts.openInProduct") }}
                  </UButton>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </UCard>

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
              <th class="px-4 py-3">{{ t("admin.fields.productId") }}</th>
              <th class="px-4 py-3">{{ t("admin.fields.kind") }}</th>
              <th class="px-4 py-3">{{ t("admin.accounts.remaining") }}</th>
              <th class="px-4 py-3">{{ t("admin.accounts.granted") }}</th>
              <th class="px-4 py-3">{{ t("admin.accounts.expiresAt") }}</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-default">
            <tr v-if="!account.buckets?.length">
              <td colspan="5" class="px-4 py-6 text-center text-muted text-sm">
                {{ t("common.noData") }}
              </td>
            </tr>
            <tr v-for="bucket in account.buckets" :key="bucket.id">
              <td class="px-4 py-2.5 text-xs">
                {{ findProductLabel(bucket.productId) }}
              </td>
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
              @click="isPlanGrantModalOpen = true"
            >
              {{ t("admin.accounts.addPlanGrant") }}
            </UButton>
          </div>
        </template>
        <table class="w-full text-left text-sm">
          <thead class="bg-muted/40 text-muted font-medium text-xs">
            <tr>
              <th class="px-4 py-3">{{ t("admin.fields.productId") }}</th>
              <th class="px-4 py-3">{{ t("admin.accounts.plan") }}</th>
              <th class="px-4 py-3">{{ t("admin.accounts.source") }}</th>
              <th class="px-4 py-3">{{ t("admin.fields.status") }}</th>
              <th class="w-px px-4 py-3 text-right" />
            </tr>
          </thead>
          <tbody class="divide-y divide-default">
            <tr v-if="!account.planGrants?.length">
              <td colspan="5" class="px-4 py-6 text-center text-muted text-sm">
                {{ t("common.noData") }}
              </td>
            </tr>
            <tr v-for="g in account.planGrants" :key="g.id">
              <td class="px-4 py-2.5 text-xs">
                {{ findProductLabel(g.productId) }}
              </td>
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
              <th class="px-4 py-3">{{ t("admin.fields.productId") }}</th>
              <th class="px-4 py-3">{{ t("admin.fields.key") }}</th>
              <th class="px-4 py-3">{{ t("admin.accounts.value") }}</th>
              <th class="px-4 py-3">{{ t("admin.accounts.reason") }}</th>
              <th class="w-px px-4 py-3 text-right" />
            </tr>
          </thead>
          <tbody class="divide-y divide-default">
            <tr v-if="!account.entitlementOverrides?.length">
              <td colspan="5" class="px-4 py-6 text-center text-muted text-sm">
                {{ t("common.noData") }}
              </td>
            </tr>
            <tr v-for="ov in account.entitlementOverrides" :key="ov.id">
              <td class="px-4 py-2.5 text-xs">
                {{ findProductLabel(ov.productId) }}
              </td>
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
              <th class="px-4 py-3">{{ t("admin.fields.productId") }}</th>
              <th class="px-4 py-3">{{ t("admin.fields.kind") }}</th>
              <th class="px-4 py-3">{{ t("admin.accounts.balanceAfter") }}</th>
              <th class="px-4 py-3">{{ t("admin.accounts.operationKey") }}</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-default">
            <tr v-if="!account.operations?.length">
              <td colspan="5" class="px-4 py-6 text-center text-muted text-sm">
                {{ t("common.noData") }}
              </td>
            </tr>
            <tr v-for="op in account.operations" :key="op.id">
              <td class="px-4 py-2.5 text-xs whitespace-nowrap">
                <AppDateTime :value="String(op.createdAt)" />
              </td>
              <td class="px-4 py-2.5 text-xs">
                {{ findProductLabel(op.productId) }}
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

      <AdminDataTable
        v-if="canViewAnalytics"
        section="usage"
        :title="t('admin.accounts.usageHistory')"
        :rows="accountUsageRows"
        :hide-columns="['accountId']"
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
        :locked-product-id="grantLockedProductId"
        @success="loadAccount"
      />

      <AppModal
        v-model:open="isEditModalOpen"
        :title="t('admin.accounts.editAccount')"
      >
        <form class="space-y-4" @submit.prevent="submitEdit">
          <UFormField :label="t('admin.fields.status')">
            <USelect
              v-model="editForm.status"
              :items="['active', 'suspended']"
              class="w-full"
            />
          </UFormField>
          <UCheckbox
            v-model="editForm.reviewFlag"
            :label="t('admin.accounts.reviewFlag')"
          />
          <UFormField :label="t('admin.accounts.displayName')">
            <UInput v-model="editForm.displayName" class="w-full" />
          </UFormField>
          <UFormField :label="t('admin.accounts.email')">
            <UInput v-model="editForm.email" type="email" class="w-full" />
          </UFormField>
          <div class="grid grid-cols-2 gap-3">
            <UFormField :label="t('admin.accounts.country')">
              <UInput v-model="editForm.country" maxlength="2" class="w-full" />
            </UFormField>
            <UFormField :label="t('admin.accounts.locale')">
              <USelect
                v-model="editForm.locale"
                :items="['en-US', 'ru']"
                class="w-full"
              />
            </UFormField>
          </div>
          <UAlert
            v-if="editError"
            color="error"
            variant="subtle"
            :description="t(errorMessageKey(editError))"
          />
          <div class="flex justify-end gap-2 pt-2">
            <UButton
              color="neutral"
              variant="ghost"
              @click="isEditModalOpen = false"
            >
              {{ t("common.cancel") }}
            </UButton>
            <UButton type="submit" color="primary" :loading="editSaving">
              {{ t("common.save") }}
            </UButton>
          </div>
        </form>
      </AppModal>

      <AppModal
        v-model:open="isPlanGrantModalOpen"
        :title="t('admin.accounts.addPlanGrant')"
      >
        <form class="space-y-4" @submit.prevent="submitPlanGrant">
          <UFormField :label="t('admin.fields.productId')">
            <USelect
              v-model="planGrantForm.productId"
              :items="productItems"
              class="w-full"
            />
          </UFormField>
          <UFormField :label="t('admin.accounts.plan')">
            <USelect
              v-model="planGrantForm.planVersionId"
              :items="planVersionItems"
              class="w-full"
            />
          </UFormField>
          <UFormField :label="t('admin.accounts.source')">
            <USelect
              v-model="planGrantForm.source"
              :items="['manual', 'beta', 'promo', 'referral', 'default']"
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
            <UButton type="submit" color="primary" :loading="planGrantSaving">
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
          <UFormField :label="t('admin.fields.productId')">
            <USelect
              v-model="entitlementForm.productId"
              :items="productItems"
              class="w-full"
            />
          </UFormField>
          <UFormField :label="t('admin.fields.key')">
            <UInput
              v-model="entitlementForm.key"
              placeholder="ai.enabled"
              class="w-full"
            />
          </UFormField>
          <UFormField :label="t('admin.accounts.value')">
            <UInput v-model="entitlementForm.value" class="w-full" />
          </UFormField>
          <UFormField :label="t('admin.accounts.reason')">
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
        v-model:open="isDeleteConfirmOpen"
        :title="t('admin.accounts.anonymizeTitle')"
        :description="t('admin.accounts.anonymizeDescription')"
        :confirm-text="t('admin.accounts.anonymize')"
        color="error"
        :loading="deleteBusy"
        @confirm="confirmDelete"
      />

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
