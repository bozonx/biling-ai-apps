<script setup lang="ts">
definePageMeta({ layout: "admin" });

const { t } = useI18n();
const admin = useAdminStore();
useHead({ title: () => t("admin.nav.accounts") });

const searchQuery = ref("");
const accounts = ref<Array<Record<string, any>>>([]);
const loading = ref(false);

const isGrantModalOpen = ref(false);
const grantTargetAccount = ref<Record<string, any> | null>(null);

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

function findProductCode(productId: string): string {
  const list = admin.catalog.products as Array<Record<string, any>> | undefined;
  return list?.find((p) => p.id === productId)?.code ?? productId.slice(0, 8);
}

function openGrantModal(acc: Record<string, any>) {
  grantTargetAccount.value = acc;
  isGrantModalOpen.value = true;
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

      <form
        class="flex items-center gap-2 shrink-0"
        @submit.prevent="loadAccounts"
      >
        <UInput
          v-model="searchQuery"
          :placeholder="t('admin.accounts.searchPlaceholder')"
          icon="i-lucide-search"
          size="sm"
          class="w-64"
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
              <td colspan="6" class="px-4 py-8 text-center text-muted text-sm">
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
              </td>
              <td class="px-4 py-2.5 text-xs">
                <span v-if="acc.email">{{ acc.email }}</span>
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
  </div>
</template>
