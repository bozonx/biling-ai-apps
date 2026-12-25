<script setup lang="ts">
definePageMeta({ layout: "admin" });

const { t } = useI18n();
const route = useRoute();
const admin = useAdminStore();

const accountId = computed(() => String(route.params.id || ""));
const account = ref<Record<string, any> | null>(null);
const loading = ref(false);
const isGrantModalOpen = ref(false);

useHead({
  title: () =>
    account.value?.email
      ? String(account.value.email)
      : `${t("admin.nav.accounts")} (${accountId.value.slice(0, 8)})`,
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

function findProductLabel(productId: string): string {
  const list = admin.catalog.products as Array<Record<string, any>> | undefined;
  const p = list?.find((item) => item.id === productId);
  return p ? `${p.name} (${p.code})` : productId;
}
</script>

<template>
  <div class="space-y-6">
    <div class="flex items-center gap-2 text-sm">
      <UButton
        to="/admin/accounts"
        color="neutral"
        variant="ghost"
        size="sm"
        icon="i-lucide-arrow-left"
      >
        {{ t("admin.accounts.backToAccounts") }}
      </UButton>
      <span class="text-muted">/</span>
      <span class="font-semibold">
        {{ account?.email || accountId }}
      </span>
    </div>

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
              <div class="flex items-center gap-2">
                <h1 class="text-xl font-bold tracking-tight">
                  {{ account.email || t("admin.accounts.unnamedAccount") }}
                </h1>
                <UBadge
                  :color="account.status === 'active' ? 'success' : 'warning'"
                  variant="subtle"
                  size="sm"
                >
                  {{ account.status }}
                </UBadge>
                <UBadge color="neutral" variant="outline" size="sm">
                  {{ account.kind }}
                </UBadge>
              </div>
              <div class="flex items-center gap-3 text-xs text-muted pt-1">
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

          <div class="flex items-center gap-2">
            <UButton
              color="primary"
              size="sm"
              icon="i-lucide-coins"
              @click="isGrantModalOpen = true"
            >
              {{ t("admin.accounts.grantCredits") }}
            </UButton>
          </div>
        </div>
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
            </tr>
          </thead>
          <tbody class="divide-y divide-default">
            <tr v-if="!account.wallets?.length">
              <td colspan="4" class="px-4 py-6 text-center text-muted text-sm">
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

      <AdminGrantCreditsModal
        v-model:open="isGrantModalOpen"
        :account-id="account.id"
        :account-label="account.email || account.id"
        @success="loadAccount"
      />
    </div>
  </div>
</template>
