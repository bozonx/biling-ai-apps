<script setup lang="ts">
definePageMeta({ layout: "admin" });

const { t } = useI18n();
const route = useRoute();
const admin = useAdminStore();

const accountId = computed(() => String(route.params.id || ""));
const account = ref<Record<string, any> | null>(null);
const loading = ref(false);
const canWriteCustomers = computed(() => admin.can("customers:write"));
const canManageStaff = computed(() => admin.can("staff:manage"));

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

useHead({
  title: () =>
    account.value?.email
      ? String(account.value.email)
      : `${t("admin.nav.accounts")} (${accountId.value.slice(0, 8)})`,
});

const products = computed(
  () => (admin.catalog.products as Array<Record<string, any>>) ?? [],
);

function findProductLabel(productId: string): string {
  const p = products.value.find((item) => item.id === productId);
  return p ? `${p.name} (${p.code})` : productId;
}

const customerProducts = computed(() => {
  if (!account.value) return [];
  const wallets = Array.isArray(account.value.wallets)
    ? (account.value.wallets as Array<Record<string, any>>)
    : [];
  const planGrants = Array.isArray(account.value.planGrants)
    ? (account.value.planGrants as Array<Record<string, any>>)
    : [];

  const productIds = new Set<string>();
  for (const w of wallets) {
    if (w.productId) productIds.add(String(w.productId));
  }
  for (const g of planGrants) {
    if (g.productId) productIds.add(String(g.productId));
  }

  return Array.from(productIds).map((productId) => {
    const wallet = wallets.find((w) => String(w.productId) === productId);
    const activeGrants = planGrants.filter(
      (g) => String(g.productId) === productId && g.status === "active",
    );
    const activePlanNames = activeGrants
      .map(
        (g) =>
          g.planVersion?.plan?.name || g.plan?.name || g.planVersionId || "—",
      )
      .filter(Boolean);

    return {
      productId,
      label: findProductLabel(productId),
      wallet: wallet ?? null,
      activePlans: activePlanNames,
    };
  });
});

async function loadAccount() {
  if (!admin.isAuthenticated || !accountId.value) return;
  loading.value = true;
  try {
    account.value = await admin.fetchAccountDetail(accountId.value);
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
              v-if="canWriteCustomers"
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

        <div
          v-if="customerProducts.length"
          class="mt-4 pt-4 border-t border-default flex flex-wrap items-center gap-2"
        >
          <span class="text-xs font-medium text-muted mr-1">
            {{ t("admin.accounts.productsSummary") }}:
          </span>
          <UButton
            v-for="item in customerProducts"
            :key="item.productId"
            :to="`/admin/products/${item.productId}/accounts/${account.id}`"
            size="xs"
            color="neutral"
            variant="soft"
            trailing-icon="i-lucide-arrow-up-right"
          >
            {{ item.label }}
          </UButton>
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

      <!-- Customer Products Summary -->
      <UCard :ui="{ body: 'p-0 overflow-x-auto' }">
        <template #header>
          <h2 class="font-semibold text-base">
            {{ t("admin.accounts.productsSummary") }}
          </h2>
        </template>
        <table class="w-full text-left text-sm">
          <thead class="bg-muted/40 text-muted font-medium text-xs">
            <tr>
              <th class="px-4 py-3">{{ t("admin.fields.productId") }}</th>
              <th class="px-4 py-3">{{ t("admin.accounts.activePlan") }}</th>
              <th class="px-4 py-3">{{ t("admin.accounts.balance") }}</th>
              <th class="px-4 py-3">{{ t("admin.accounts.held") }}</th>
              <th class="px-4 py-3">{{ t("admin.accounts.debt") }}</th>
              <th class="w-px px-4 py-3 text-right" />
            </tr>
          </thead>
          <tbody class="divide-y divide-default">
            <tr v-if="!customerProducts.length">
              <td colspan="6" class="px-4 py-6 text-center text-muted text-sm">
                {{ t("common.noData") }}
              </td>
            </tr>
            <tr v-for="item in customerProducts" :key="item.productId">
              <td class="px-4 py-2.5 text-xs font-medium">
                {{ item.label }}
              </td>
              <td class="px-4 py-2.5 text-xs">
                <span v-if="item.activePlans.length">
                  {{ item.activePlans.join(", ") }}
                </span>
                <span v-else class="text-muted">—</span>
              </td>
              <td class="px-4 py-2.5 font-mono text-xs">
                <AppCredits
                  v-if="item.wallet"
                  :milli="item.wallet.balanceMilli"
                />
                <span v-else class="text-muted">—</span>
              </td>
              <td class="px-4 py-2.5 font-mono text-xs">
                <AppCredits v-if="item.wallet" :milli="item.wallet.heldMilli" />
                <span v-else class="text-muted">—</span>
              </td>
              <td class="px-4 py-2.5 font-mono text-xs">
                <AppCredits v-if="item.wallet" :milli="item.wallet.debtMilli" />
                <span v-else class="text-muted">—</span>
              </td>
              <td class="px-4 py-2.5 text-right whitespace-nowrap">
                <UButton
                  :to="`/admin/products/${item.productId}/accounts/${account.id}`"
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  icon="i-lucide-arrow-up-right"
                >
                  {{ t("admin.accounts.openInProduct") }}
                </UButton>
              </td>
            </tr>
          </tbody>
        </table>
      </UCard>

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

      <AppConfirmModal
        v-model:open="isDeleteConfirmOpen"
        :title="t('admin.accounts.anonymizeTitle')"
        :description="t('admin.accounts.anonymizeDescription')"
        :confirm-text="t('admin.accounts.anonymize')"
        color="error"
        :loading="deleteBusy"
        @confirm="confirmDelete"
      />
    </div>
  </div>
</template>
