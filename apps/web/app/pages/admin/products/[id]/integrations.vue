<script setup lang="ts">
definePageMeta({ layout: "admin" });

const { t, locale } = useI18n();
const admin = useAdminStore();
const {
  product,
  productModalScope,
  productKeys,
  productWebhooks,
  productProviderCredentials,
} = useAdminProduct();

useHead({
  title: () =>
    product.value
      ? `${product.value.name} · ${t("admin.nav.product.integrations")}`
      : t("admin.nav.product.integrations"),
});

const deliveries = ref<Array<Record<string, any>>>([]);
const loadingDeliveries = ref(false);

async function loadDeliveries() {
  if (!admin.isAuthenticated || !product.value?.id) return;
  loadingDeliveries.value = true;
  try {
    deliveries.value = (await admin.fetchWebhookDeliveries({
      productId: String(product.value.id),
    })) as Array<Record<string, any>>;
  } catch {
    deliveries.value = [];
  } finally {
    loadingDeliveries.value = false;
  }
}

async function handleRetry(deliveryId: string) {
  const ok = await admin.retryWebhookDelivery(deliveryId);
  if (ok) {
    await loadDeliveries();
  }
}

function statusColor(
  status: string,
): "success" | "warning" | "error" | "neutral" {
  if (status === "delivered") return "success";
  if (status === "pending") return "warning";
  if (status === "dead" || status === "failed") return "error";
  return "neutral";
}

function formatDate(value: unknown): string {
  if (!value) return "—";
  return new Date(String(value)).toLocaleString(locale.value);
}

function formatDeliveryStatus(status: unknown): string {
  return t(localeKeyFor(deliveryStatuses, status));
}

function formatDeliveryError(error: unknown): string {
  if (!error) return "—";
  const text = String(error);
  if (text === "Endpoint disabled") {
    return t("admin.webhooks.endpointDisabled");
  }
  const httpStatus = /^HTTP (\d{3})$/.exec(text)?.[1];
  if (httpStatus) {
    return t("admin.webhooks.httpError", { status: httpStatus });
  }
  return t(errorMessageKey(new ApiError(text)));
}

watch(
  () => [admin.isAuthenticated, product.value?.id],
  () => {
    void loadDeliveries();
  },
  { immediate: true },
);
</script>

<template>
  <div class="space-y-6">
    <AppPageHeader :title="t('admin.nav.product.integrations')" />

    <template v-if="product">
      <AdminDataTable
        section="keys"
        :rows="productKeys"
        :hide-columns="['id', 'productId']"
        :default-values="{ productId: product.id }"
        :locked-fields="['productId']"
        :scope="productModalScope"
      />

      <AdminDataTable
        section="webhookEndpoints"
        :rows="productWebhooks"
        :hide-columns="['id', 'productId']"
        :default-values="{ productId: product.id }"
        :locked-fields="['productId']"
        :scope="productModalScope"
        @webhook-tested="loadDeliveries"
      />

      <UCard :ui="{ body: 'p-0 overflow-x-auto' }">
        <template #header>
          <div class="flex items-center justify-between gap-4">
            <div class="flex items-center gap-2">
              <h2 class="font-semibold text-base">
                {{ t("admin.webhooks.deliveriesTitle") }}
              </h2>
              <UBadge color="neutral" variant="subtle" size="sm">
                {{ deliveries.length }}
              </UBadge>
            </div>
            <UButton
              color="neutral"
              variant="ghost"
              size="xs"
              icon="i-lucide-refresh-cw"
              :loading="loadingDeliveries"
              @click="loadDeliveries"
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
                  {{ t("admin.webhooks.eventType") }}
                </th>
                <th class="px-4 py-3 whitespace-nowrap">
                  {{ t("admin.fields.status") }}
                </th>
                <th class="px-4 py-3 whitespace-nowrap">
                  {{ t("admin.webhooks.attempts") }}
                </th>
                <th class="px-4 py-3 whitespace-nowrap">
                  {{ t("admin.webhooks.lastError") }}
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
              <tr v-if="deliveries.length === 0">
                <td
                  colspan="6"
                  class="px-4 py-6 text-center text-muted text-sm"
                >
                  {{ t("common.noData") }}
                </td>
              </tr>
              <tr
                v-for="d in deliveries"
                v-else
                :key="d.id"
                class="hover:bg-muted/20"
              >
                <td class="px-4 py-2.5 text-xs font-mono">
                  {{ d.event?.type ?? d.eventType ?? "—" }}
                </td>
                <td class="px-4 py-2.5 text-xs">
                  <UBadge
                    :color="statusColor(String(d.status))"
                    variant="subtle"
                    size="xs"
                  >
                    {{ formatDeliveryStatus(d.status) }}
                  </UBadge>
                </td>
                <td class="px-4 py-2.5 text-xs font-mono">
                  {{ d.attempts ?? 0 }}
                </td>
                <td class="px-4 py-2.5 text-xs text-muted max-w-xs truncate">
                  {{ formatDeliveryError(d.lastError) }}
                </td>
                <td class="px-4 py-2.5 text-xs whitespace-nowrap">
                  {{ formatDate(d.createdAt) }}
                </td>
                <td class="px-4 py-2 text-right whitespace-nowrap">
                  <UButton
                    v-if="d.status === 'dead' || d.status === 'failed'"
                    color="neutral"
                    variant="soft"
                    size="xs"
                    icon="i-lucide-rotate-cw"
                    @click="handleRetry(String(d.id))"
                  >
                    {{ t("common.retry") }}
                  </UButton>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </UCard>

      <AdminProductProviderCredentialsCard
        :product-id="product.id"
        :rows="productProviderCredentials as any"
      />
    </template>
  </div>
</template>
