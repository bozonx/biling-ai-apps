<script setup lang="ts">
definePageMeta({ layout: "admin" });

const { t } = useI18n();
const admin = useAdminStore();
const { product } = useAdminProduct();

useHead({
  title: () =>
    product.value
      ? `${product.value.name} · ${t("admin.nav.product.accounts")}`
      : t("admin.nav.product.accounts"),
});

const searchQuery = ref("");
const accounts = ref<Array<Record<string, any>>>([]);
const loading = ref(false);
const canWriteCustomers = computed(() => admin.can("customers:write"));

const isGrantModalOpen = ref(false);
const grantTargetAccount = ref<Record<string, any> | null>(null);

function openGrantModal(acc: Record<string, any>) {
  grantTargetAccount.value = acc;
  isGrantModalOpen.value = true;
}

async function loadAccounts() {
  if (!admin.isAuthenticated) return;
  loading.value = true;
  try {
    accounts.value = await admin.fetchAccounts(searchQuery.value);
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

const productAccounts = computed(() => {
  if (!product.value?.id) return [];
  const pid = product.value.id;
  return accounts.value.filter(
    (acc) =>
      Array.isArray(acc.wallets) &&
      acc.wallets.some((w: Record<string, any>) => w.productId === pid),
  );
});

function findProductWallet(acc: Record<string, any>) {
  if (!product.value?.id || !Array.isArray(acc.wallets)) return null;
  return (
    acc.wallets.find(
      (w: Record<string, any>) => w.productId === product.value?.id,
    ) ?? null
  );
}
</script>

<template>
  <div class="space-y-6">
    <div
      class="flex flex-col sm:flex-row sm:items-center justify-between gap-4"
    >
      <AppPageHeader
        :title="t('admin.nav.product.accounts')"
        :info="t('admin.accounts.info')"
      />

      <form
        class="flex items-center gap-2 shrink-0"
        @submit.prevent="loadAccounts"
      >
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
    </div>

    <UCard v-if="product" :ui="{ body: 'p-0 overflow-x-auto' }">
      <template #header>
        <div class="flex items-center justify-between gap-4">
          <div class="flex items-center gap-2">
            <h2 class="font-semibold text-base">
              {{ t("admin.nav.product.accounts") }}
            </h2>
            <UBadge color="neutral" variant="subtle" size="sm">
              {{ productAccounts.length }}
            </UBadge>
          </div>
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
                {{ t("wallet.balance") }}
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
            <tr v-if="productAccounts.length === 0">
              <td colspan="7" class="px-4 py-8 text-center text-muted text-sm">
                {{ t("common.noData") }}
              </td>
            </tr>
            <tr
              v-for="acc in productAccounts"
              v-else
              :key="acc.id"
              class="hover:bg-muted/20 transition-colors"
            >
              <td class="px-4 py-2.5 font-mono text-xs whitespace-nowrap">
                <div class="inline-flex items-center gap-1">
                  <NuxtLink
                    :to="`/admin/products/${product.id}/accounts/${acc.id}`"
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
              </td>
              <td class="px-4 py-2.5 text-xs font-mono">
                <AppCredits
                  v-if="findProductWallet(acc)"
                  :milli="findProductWallet(acc).balanceMilli"
                />
                <span v-else class="text-muted">—</span>
              </td>
              <td class="px-4 py-2.5 text-xs whitespace-nowrap">
                <AppDateTime
                  v-if="acc.createdAt"
                  :value="String(acc.createdAt)"
                />
              </td>
              <td class="px-4 py-2 text-right whitespace-nowrap">
                <div class="inline-flex items-center justify-end gap-1">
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
                    :to="`/admin/products/${product.id}/accounts/${acc.id}`"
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
      v-if="grantTargetAccount && product"
      v-model:open="isGrantModalOpen"
      :account-id="grantTargetAccount.id"
      :account-label="grantTargetAccount.email || grantTargetAccount.id"
      :locked-product-id="String(product.id)"
      @success="loadAccounts"
    />
  </div>
</template>
