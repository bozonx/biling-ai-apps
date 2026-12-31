<script setup lang="ts">
import { meBillingSchema, type MeBilling } from "@billing/contracts";

const { t, locale } = useI18n();
useHead({ title: () => t("billing.title") });
const api = useApi();

const billing = ref<MeBilling | null>(null);
const loading = ref(false);
const loadError = ref<unknown>(null);

async function load() {
  loading.value = true;
  loadError.value = null;
  try {
    billing.value = await api.get("/me/billing", meBillingSchema);
  } catch (err) {
    loadError.value = err;
  } finally {
    loading.value = false;
  }
}

onMounted(() => void load());

const subscriptions = computed(() => billing.value?.subscriptions ?? []);
const payments = computed(() => billing.value?.payments ?? []);
const productNames = computed(() => billing.value?.productNames ?? {});

const paymentColumns = computed(() => [
  { key: "createdAt", label: t("billing.columns.date") },
  { key: "planName", label: t("billing.columns.item") },
  { key: "source", label: t("billing.columns.source") },
  {
    key: "amountMicros",
    label: t("billing.columns.amount"),
    align: "right" as const,
  },
  {
    key: "status",
    label: t("billing.columns.status"),
    align: "right" as const,
  },
]);
</script>

<template>
  <div class="space-y-6">
    <AppPageHeader
      :title="t('billing.title')"
      :description="t('billing.description')"
    >
      <template #actions>
        <UButton
          icon="i-lucide-refresh-cw"
          color="neutral"
          variant="outline"
          :label="t('common.refresh')"
          :loading="loading"
          @click="load()"
        />
      </template>
    </AppPageHeader>

    <AppErrorState
      v-if="loadError"
      :error="loadError"
      :retrying="loading"
      @retry="load()"
    />

    <template v-else>
      <AppSection :title="t('billing.subscriptionsTitle')">
        <div v-if="loading && !billing" class="space-y-3">
          <USkeleton v-for="idx in 2" :key="idx" class="h-24 rounded-lg" />
        </div>

        <AppEmptyState
          v-else-if="subscriptions.length === 0"
          icon="i-lucide-credit-card"
          :title="t('billing.subscriptionsEmpty')"
          :description="t('billing.subscriptionsEmptyDescription')"
        />

        <div v-else class="space-y-3">
          <div
            v-for="sub in subscriptions"
            :key="sub.id"
            class="space-y-2 rounded-lg border border-default p-4"
          >
            <div class="flex flex-wrap items-start justify-between gap-2">
              <div class="space-y-1">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="font-semibold text-highlighted">
                    {{ sub.planName }}
                  </span>
                  <UBadge
                    :color="sub.planKind === 'bundle' ? 'info' : 'neutral'"
                    variant="subtle"
                    size="xs"
                  >
                    {{ planKindLabel(sub.planKind) }}
                  </UBadge>
                  <UBadge
                    :color="subscriptionStatusColor(sub.status)"
                    variant="subtle"
                    size="xs"
                  >
                    {{ subscriptionStatusLabel(sub.status) }}
                  </UBadge>
                </div>

                <div class="flex flex-wrap items-center gap-1.5 text-xs">
                  <span class="text-muted">
                    {{ t("storefront.includedProducts") }}
                  </span>
                  <NuxtLink
                    v-for="code in sub.productScope"
                    :key="code"
                    :to="`/p/${encodeURIComponent(code)}`"
                    class="inline-flex"
                  >
                    <UBadge
                      color="primary"
                      variant="subtle"
                      size="xs"
                      class="hover:opacity-80"
                    >
                      {{ productDisplayName(code, productNames) }}
                    </UBadge>
                  </NuxtLink>
                </div>
              </div>

              <div class="text-right text-xs text-muted">
                <div>
                  {{ t("billing.periodEnd") }}
                  <AppDateTime :value="sub.currentPeriodEnd" />
                </div>
                <div v-if="sub.cancelAtPeriodEnd" class="mt-0.5 text-warning">
                  {{ t("billing.cancelScheduled") }}
                </div>
              </div>
            </div>

            <UAlert
              v-if="sub.productScope.length > 1"
              color="info"
              variant="subtle"
              icon="i-lucide-layers"
              :description="
                t('billing.bundleMultiProductNotice', {
                  products: sub.productScope
                    .map((code) => productDisplayName(code, productNames))
                    .join(', '),
                })
              "
            />
          </div>
        </div>
      </AppSection>

      <AppSection :title="t('billing.paymentsTitle')">
        <div class="-mx-4 sm:-mx-6">
          <AppDataTable
            :columns="paymentColumns"
            :rows="payments"
            :loading="loading && !billing"
            :empty-title="t('billing.paymentsEmpty')"
            :empty-description="t('billing.paymentsEmptyDescription')"
          >
            <template #cell-createdAt="{ row }">
              <AppDateTime :value="row.paidAt ?? row.createdAt" />
            </template>
            <template #cell-planName="{ row }">
              <span class="text-highlighted">
                {{ row.planName ?? paymentKindLabel(row.kind) }}
              </span>
            </template>
            <template #cell-source="{ row }">
              <UBadge color="neutral" variant="subtle" size="xs">
                {{ paymentSourceLabel(row.source) }}
              </UBadge>
            </template>
            <template #cell-amountMicros="{ row }">
              <span class="font-mono text-sm font-medium text-highlighted">
                {{ formatOfferPrice(row.amountMicros, row.currency, locale) }}
              </span>
            </template>
            <template #cell-status="{ row }">
              <UBadge
                :color="paymentStatusColor(row.status)"
                variant="subtle"
                size="xs"
              >
                {{ paymentStatusLabel(row.status) }}
              </UBadge>
            </template>
          </AppDataTable>
        </div>
      </AppSection>
    </template>
  </div>
</template>
