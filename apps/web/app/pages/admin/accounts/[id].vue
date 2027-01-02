<script setup lang="ts">
import type { DropdownMenuItem } from "@nuxt/ui";
import { errorMessageKey } from "~/utils/api-error";
import { localeKeyFor } from "~/utils/locale-keys";
import {
  billingAccountKinds,
  billingAccountStatuses,
} from "~/utils/admin-locale-keys";

definePageMeta({ layout: "admin" });

const { t } = useI18n();
const route = useRoute();
const toast = useToast();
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

const staffLink = computed(() =>
  account.value?.ownerIdentityId && !account.value.owner?.deletedAt
    ? `/admin/staff/${account.value.ownerIdentityId}`
    : undefined,
);
const isStaff = computed(() =>
  Boolean(staffLink.value && account.value?.owner?._count?.staffRoles),
);
const accountActions = computed<DropdownMenuItem[][]>(() => {
  const regular: DropdownMenuItem[] = [];
  if (admin.can("audit:read")) {
    regular.push({
      label: t("admin.lifecycle.history"),
      icon: "i-lucide-history",
      to: { path: "/admin/audit", query: { targetId: accountId.value } },
    });
  }
  if (account.value?.status === "deleted")
    return regular.length ? [regular] : [];
  if (canWriteCustomers.value) {
    regular.push({
      label: t("common.edit"),
      icon: "i-lucide-pencil",
      onSelect: openEditModal,
    });
    const current = account.value?.status;
    if (current === "active" || current === "suspended") {
      const next = current === "active" ? "suspended" : "active";
      regular.push({
        label:
          next === "suspended"
            ? t("admin.lifecycle.suspendAccount")
            : t("admin.lifecycle.activateAccount"),
        icon: next === "suspended" ? "i-lucide-lock" : "i-lucide-lock-open",
        onSelect: () => void changeStatus(accountId.value, current, next),
      });
    }
    if (account.value?.partner) {
      const enabled = Boolean(account.value.partner.disabledAt);
      regular.push({
        label: enabled
          ? t("admin.lifecycle.enablePartner")
          : t("admin.lifecycle.disablePartner"),
        icon: enabled ? "i-lucide-user-check" : "i-lucide-user-x",
        onSelect: () => void changePartnerStatus(accountId.value, enabled),
      });
    }
  }
  if (canManageStaff.value && staffLink.value && !isStaff.value) {
    regular.push({
      label: t("admin.staff.assignRoles"),
      icon: "i-lucide-shield-check",
      to: staffLink.value,
    });
  }
  return [
    regular,
    ...(canWriteCustomers.value
      ? [
          [
            {
              label: t("admin.accounts.anonymize"),
              icon: "i-lucide-trash-2",
              color: "error" as const,
              onSelect: () => {
                isDeleteConfirmOpen.value = true;
              },
            },
          ],
        ]
      : []),
  ].filter((group) => group.length > 0);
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

async function changeStatus(
  id: string,
  current: "active" | "suspended",
  next: "active" | "suspended",
  allowUndo = true,
) {
  try {
    await admin.updateAccount(id, { status: next, expectedStatus: current });
    if (accountId.value === id) await loadAccount();
    toast.add({
      title: t("admin.lifecycle.stateSaved"),
      actions: allowUndo
        ? [
            {
              label: t("admin.lifecycle.undo"),
              onClick: () => void changeStatus(id, next, current, false),
            },
          ]
        : [],
    });
  } catch (error) {
    toast.add({ title: t(errorMessageKey(error)), color: "error" });
  }
}

async function changePartnerStatus(id: string, enabled: boolean) {
  try {
    await admin.setPartnerStatus(id, enabled);
    if (id === accountId.value) await loadAccount();
    toast.add({ title: t("admin.lifecycle.stateSaved") });
  } catch (error) {
    toast.add({ title: t(errorMessageKey(error)), color: "error" });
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
                  v-if="isStaff"
                  :as="admin.can('staff:read') ? 'a' : 'span'"
                  :href="admin.can('staff:read') ? staffLink : undefined"
                  :class="{ 'hover:underline': admin.can('staff:read') }"
                  color="info"
                  variant="subtle"
                  size="sm"
                >
                  {{ t("admin.staff.name") }}
                </UBadge>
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
                  {{ t(localeKeyFor(billingAccountStatuses, account.status)) }}
                </UBadge>
                <UBadge color="neutral" variant="outline" size="sm">
                  {{ t(localeKeyFor(billingAccountKinds, account.kind)) }}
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
                <i18n-t
                  v-if="account.deletedAt"
                  keypath="admin.lifecycle.deletedAt"
                  tag="span"
                >
                  <template #date
                    ><AppDateTime :value="String(account.deletedAt)"
                  /></template>
                </i18n-t>
                <i18n-t
                  v-if="account.deletedBy"
                  keypath="admin.lifecycle.deletedBy"
                  tag="span"
                >
                  <template #actor
                    ><AppCopyValue :value="String(account.deletedBy)"
                  /></template>
                </i18n-t>
                <span v-if="account.email">{{ account.email }}</span>
                <span v-if="account.country">· {{ account.country }}</span>
                <span v-if="account.locale">· {{ account.locale }}</span>
                <span>·</span>
                <div class="flex items-center gap-1 font-mono">
                  <span>{{ t("admin.fields.accountId") }}</span>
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

          <UDropdownMenu
            v-if="accountActions.length"
            :items="accountActions"
            :content="{ align: 'end' }"
          >
            <UButton
              color="neutral"
              variant="ghost"
              icon="i-lucide-ellipsis"
              :aria-label="t('common.actions')"
            />
          </UDropdownMenu>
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
        <details
          v-if="account.owner?.bindings?.length"
          class="mt-4 border-t border-default pt-3 text-sm"
        >
          <summary class="cursor-pointer font-medium text-muted">
            {{ t("admin.accounts.technicalInfo") }}
          </summary>
          <dl
            v-for="binding in account.owner.bindings"
            :key="binding.id"
            class="mt-3 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 text-xs"
          >
            <dt class="text-muted">{{ t("admin.accounts.issuer") }}</dt>
            <dd class="min-w-0 flex">
              <AppCopyValue :value="binding.issuer" />
            </dd>
            <dt class="text-muted">{{ t("admin.accounts.subject") }}</dt>
            <dd class="min-w-0 flex">
              <AppCopyValue :value="binding.subject" />
            </dd>
          </dl>
        </details>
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
