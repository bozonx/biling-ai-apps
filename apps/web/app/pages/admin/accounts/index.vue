<script setup lang="ts">
definePageMeta({ layout: "admin" });

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const admin = useAdminStore();
useHead({ title: () => t("admin.nav.accounts") });

const searchQuery = ref("");
const statusFilter = ref("all");
const reviewFlagFilter = ref("all");
const planVersionIdFilter = computed(() =>
  typeof route.query.planVersionId === "string"
    ? route.query.planVersionId
    : "",
);
const accounts = ref<Array<Record<string, any>>>([]);
const loading = ref(false);
const emailsCopied = ref(false);

const filteredPlanVersionLabel = computed(() => {
  if (!planVersionIdFilter.value) return "";
  const versions = (admin.catalog.versions ?? []) as Array<Record<string, any>>;
  const pv = versions.find((v) => v.id === planVersionIdFilter.value);
  if (!pv) return planVersionIdFilter.value.slice(0, 8);
  const plans = (admin.catalog.plans ?? []) as Array<Record<string, any>>;
  const plan = plans.find((p) => p.id === pv.planId);
  return plan ? `${plan.name} · v${pv.version}` : `v${pv.version}`;
});

const availableEmails = computed(() => [
  ...new Set(
    accounts.value
      .map((acc) => (typeof acc.email === "string" ? acc.email.trim() : ""))
      .filter(Boolean),
  ),
]);

async function copyEmails() {
  if (!availableEmails.value.length || !navigator?.clipboard) return;
  await navigator.clipboard.writeText(availableEmails.value.join(", "));
  emailsCopied.value = true;
  setTimeout(() => {
    emailsCopied.value = false;
  }, 2000);
}

function clearPlanVersionFilter() {
  const nextQuery = { ...route.query };
  delete nextQuery.planVersionId;
  void router.replace({ query: nextQuery });
}

const isGrantModalOpen = ref(false);
const grantTargetAccount = ref<Record<string, any> | null>(null);
const canWriteCustomers = computed(() => admin.can("customers:write"));

const isCreateModalOpen = ref(false);
const createSaving = ref(false);
const createError = ref<unknown>(null);
const createForm = reactive({
  displayName: "",
  email: "",
  country: "",
  locale: "en-US",
});

const statusOptions = computed(() => [
  { label: t("admin.accounts.filterAllStatuses"), value: "all" },
  { label: "active", value: "active" },
  { label: "suspended", value: "suspended" },
  { label: "deleted", value: "deleted" },
]);

const reviewOptions = computed(() => [
  { label: t("admin.accounts.filterAllReview"), value: "all" },
  { label: t("admin.accounts.reviewOnly"), value: "true" },
]);

async function loadAccounts() {
  if (!admin.isAuthenticated) return;
  loading.value = true;
  try {
    accounts.value = await admin.fetchAccounts(searchQuery.value, {
      status: statusFilter.value,
      reviewFlag: reviewFlagFilter.value,
      planVersionId: planVersionIdFilter.value || undefined,
    });
  } catch {
    accounts.value = [];
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  if (admin.isAuthenticated) void loadAccounts();
});

watch(
  () => admin.isAuthenticated,
  (auth) => {
    if (auth) void loadAccounts();
  },
);

watch([statusFilter, reviewFlagFilter, planVersionIdFilter], () => {
  if (admin.isAuthenticated) void loadAccounts();
});

function findProductCode(productId: string): string {
  const list = admin.catalog.products as Array<Record<string, any>> | undefined;
  return list?.find((p) => p.id === productId)?.code ?? productId.slice(0, 8);
}

function openGrantModal(acc: Record<string, any>) {
  grantTargetAccount.value = acc;
  isGrantModalOpen.value = true;
}

async function submitCreateAccount() {
  createSaving.value = true;
  createError.value = null;
  try {
    await admin.createAccount({
      displayName: createForm.displayName.trim() || null,
      email: createForm.email.trim() || null,
      country: createForm.country.trim() || null,
      locale: createForm.locale || "en-US",
    });
    createForm.displayName = "";
    createForm.email = "";
    createForm.country = "";
    createForm.locale = "en-US";
    isCreateModalOpen.value = false;
    await loadAccounts();
  } catch (err) {
    createError.value = err;
  } finally {
    createSaving.value = false;
  }
}
</script>

<template>
  <div class="space-y-6">
    <div
      class="flex flex-col sm:flex-row sm:items-center justify-between gap-4"
    >
      <AppPageHeader
        :title="t('admin.nav.accounts')"
        :info="t('admin.accounts.info')"
      />

      <div class="flex flex-wrap items-center gap-2 shrink-0">
        <USelect
          v-model="statusFilter"
          :items="statusOptions"
          size="sm"
          class="w-36"
        />
        <USelect
          v-model="reviewFlagFilter"
          :items="reviewOptions"
          size="sm"
          class="w-36"
        />
        <form class="flex items-center gap-2" @submit.prevent="loadAccounts">
          <UInput
            v-model="searchQuery"
            :placeholder="t('admin.accounts.searchPlaceholder')"
            icon="i-lucide-search"
            size="sm"
            class="w-56"
          />
          <UButton
            type="submit"
            color="neutral"
            variant="outline"
            size="sm"
            :loading="loading"
          >
            {{ t("common.search") }}
          </UButton>
        </form>
        <UButton
          v-if="canWriteCustomers"
          color="primary"
          size="sm"
          icon="i-lucide-user-plus"
          @click="isCreateModalOpen = true"
        >
          {{ t("admin.accounts.createAccount") }}
        </UButton>
      </div>
    </div>

    <div
      v-if="planVersionIdFilter"
      class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/30 bg-primary/5 px-3.5 py-2 text-xs"
    >
      <div class="flex items-center gap-2">
        <UIcon name="i-lucide-filter" class="size-3.5 text-primary" />
        <span>
          {{
            t("admin.accounts.filteredByPlanVersion", {
              version: filteredPlanVersionLabel,
            })
          }}
        </span>
      </div>
      <UButton
        color="neutral"
        variant="ghost"
        size="xs"
        icon="i-lucide-x"
        @click="clearPlanVersionFilter"
      >
        {{ t("admin.accounts.clearFilter") }}
      </UButton>
    </div>

    <UCard :ui="{ body: 'p-0 overflow-x-auto' }">
      <template #header>
        <div class="flex items-center justify-between gap-4">
          <div class="flex items-center gap-2">
            <h2 class="font-semibold text-base">
              {{ t("admin.nav.accounts") }}
            </h2>
            <UBadge color="neutral" variant="subtle" size="sm">
              {{ accounts.length }}
            </UBadge>
          </div>
          <div class="flex items-center gap-2">
            <UButton
              v-if="availableEmails.length > 0"
              color="neutral"
              variant="outline"
              size="xs"
              :icon="emailsCopied ? 'i-lucide-check' : 'i-lucide-copy'"
              @click="copyEmails"
            >
              {{
                emailsCopied
                  ? t("admin.accounts.emailsCopied", {
                      count: availableEmails.length,
                    })
                  : t("admin.accounts.copyEmails", {
                      count: availableEmails.length,
                    })
              }}
            </UButton>
            <UButton
              color="neutral"
              variant="ghost"
              size="xs"
              icon="i-lucide-refresh-cw"
              :loading="loading"
              @click="loadAccounts"
            >
              {{ t("common.refresh") }}
            </UButton>
          </div>
        </div>
      </template>

      <div class="overflow-x-auto">
        <table class="w-full text-left text-sm">
          <thead class="bg-muted/40 text-muted font-medium text-xs">
            <tr>
              <th class="px-4 py-3 whitespace-nowrap">
                {{ t("admin.fields.id") }}
              </th>
              <th class="px-4 py-3 whitespace-nowrap">
                {{ t("admin.accounts.displayName") }}
              </th>
              <th class="px-4 py-3 whitespace-nowrap">
                {{ t("admin.accounts.email") }}
              </th>
              <th class="px-4 py-3 whitespace-nowrap">
                {{ t("admin.fields.status") }}
              </th>
              <th class="px-4 py-3 whitespace-nowrap">
                {{ t("admin.accounts.wallets") }}
              </th>
              <th class="px-4 py-3 whitespace-nowrap">
                {{ t("admin.fields.createdAt") }}
              </th>
              <th class="px-4 py-3 text-right whitespace-nowrap">
                {{ t("admin.actionsColumn") }}
              </th>
            </tr>
          </thead>
          <tbody class="divide-y divide-default">
            <tr v-if="accounts.length === 0">
              <td colspan="7" class="px-4 py-8 text-center text-muted text-sm">
                {{ t("common.noData") }}
              </td>
            </tr>
            <tr
              v-for="acc in accounts"
              v-else
              :key="acc.id"
              class="hover:bg-muted/20 transition-colors"
            >
              <td class="px-4 py-2.5 font-mono text-xs whitespace-nowrap">
                <div class="inline-flex items-center gap-1">
                  <NuxtLink
                    :to="`/admin/accounts/${acc.id}`"
                    class="inline-flex items-center gap-1 text-primary hover:underline font-medium"
                  >
                    <span>{{ String(acc.id).slice(0, 8) }}...</span>
                    <UIcon
                      name="i-lucide-arrow-right"
                      class="size-3 text-muted"
                    />
                  </NuxtLink>
                  <AppCopyValue :value="String(acc.id)" icon-only />
                </div>
              </td>
              <td class="px-4 py-2.5 text-xs">
                <span v-if="acc.owner?.displayName">{{
                  acc.owner.displayName
                }}</span>
                <span v-else class="text-muted">—</span>
              </td>
              <td class="px-4 py-2.5 text-xs">
                <div v-if="acc.email" class="inline-flex items-center gap-1">
                  <span>{{ acc.email }}</span>
                  <AppCopyValue :value="acc.email" icon-only />
                </div>
                <span v-else class="text-muted">—</span>
              </td>
              <td class="px-4 py-2.5 text-xs">
                <div class="flex items-center gap-1.5">
                  <UBadge
                    :color="
                      acc.status === 'active'
                        ? 'success'
                        : acc.status === 'suspended'
                          ? 'warning'
                          : 'error'
                    "
                    variant="subtle"
                    size="xs"
                  >
                    {{ acc.status }}
                  </UBadge>
                  <UBadge
                    v-if="acc.reviewFlag"
                    color="error"
                    variant="outline"
                    size="xs"
                  >
                    {{ t("admin.accounts.reviewFlag") }}
                  </UBadge>
                </div>
              </td>
              <td class="px-4 py-2.5 text-xs">
                <div
                  v-if="Array.isArray(acc.wallets) && acc.wallets.length > 0"
                  class="flex flex-wrap gap-1.5"
                >
                  <UBadge
                    v-for="w in acc.wallets"
                    :key="w.productId"
                    color="neutral"
                    variant="subtle"
                    size="xs"
                    class="font-mono"
                  >
                    {{ findProductCode(w.productId) }}:
                    <AppCredits :milli="w.balanceMilli" class="ml-1" />
                  </UBadge>
                </div>
                <span v-else class="text-muted">—</span>
              </td>
              <td class="px-4 py-2.5 text-xs whitespace-nowrap">
                <AppDateTime
                  v-if="acc.createdAt"
                  :value="String(acc.createdAt)"
                />
              </td>
              <td class="px-4 py-2 text-right whitespace-nowrap">
                <div class="flex items-center justify-end gap-1">
                  <UButton
                    v-if="acc.status !== 'deleted' && canWriteCustomers"
                    color="primary"
                    variant="soft"
                    size="xs"
                    icon="i-lucide-coins"
                    @click="openGrantModal(acc)"
                  >
                    {{ t("admin.accounts.grantCredits") }}
                  </UButton>
                  <UButton
                    :to="`/admin/accounts/${acc.id}`"
                    color="neutral"
                    variant="ghost"
                    size="xs"
                    icon="i-lucide-arrow-right"
                    :title="t('common.moreInfo')"
                  />
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </UCard>

    <AdminGrantCreditsModal
      v-if="grantTargetAccount"
      v-model:open="isGrantModalOpen"
      :account-id="grantTargetAccount.id"
      :account-label="grantTargetAccount.email || grantTargetAccount.id"
      @success="loadAccounts"
    />

    <AppModal
      v-model:open="isCreateModalOpen"
      :title="t('admin.accounts.createAccount')"
    >
      <form class="space-y-4" @submit.prevent="submitCreateAccount">
        <UFormField :label="t('admin.accounts.displayName')">
          <UInput v-model="createForm.displayName" class="w-full" />
        </UFormField>
        <UFormField :label="t('admin.accounts.email')">
          <UInput v-model="createForm.email" type="email" class="w-full" />
        </UFormField>
        <div class="grid grid-cols-2 gap-3">
          <UFormField :label="t('admin.accounts.country')">
            <UInput
              v-model="createForm.country"
              maxlength="2"
              placeholder="US"
              class="w-full"
            />
          </UFormField>
          <UFormField :label="t('admin.accounts.locale')">
            <USelect
              v-model="createForm.locale"
              :items="['en-US', 'ru']"
              class="w-full"
            />
          </UFormField>
        </div>
        <UAlert
          v-if="createError"
          color="error"
          variant="subtle"
          :description="t(errorMessageKey(createError))"
        />
        <div class="flex justify-end gap-2 pt-2">
          <UButton
            color="neutral"
            variant="ghost"
            @click="isCreateModalOpen = false"
          >
            {{ t("common.cancel") }}
          </UButton>
          <UButton type="submit" color="primary" :loading="createSaving">
            {{ t("common.create") }}
          </UButton>
        </div>
      </form>
    </AppModal>
  </div>
</template>
