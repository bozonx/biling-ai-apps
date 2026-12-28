<script setup lang="ts">
definePageMeta({ layout: "admin" });

const { t, locale } = useI18n();
const admin = useAdminStore();
useHead({ title: () => t("admin.sections.keys") });

const selectedProductId = ref<string>("");
const deliveries = ref<Array<Record<string, any>>>([]);
const loadingDeliveries = ref(false);
const showDeliveries = ref(true);

const productOptions = computed(() => {
  const list = admin.catalog.products as Array<Record<string, any>> | undefined;
  return [
    { label: t("admin.allProducts"), value: "" },
    ...(list ?? []).map((p) => ({
      label: `${p.name} (${p.code})`,
      value: p.id,
    })),
  ];
});

const filteredKeys = computed(() => {
  const list = admin.catalog.keys as Array<Record<string, any>> | undefined;
  if (!selectedProductId.value) return list ?? [];
  return list?.filter((k) => k.productId === selectedProductId.value) ?? [];
});

const filteredWebhooks = computed(() => {
  const list = admin.catalog.webhookEndpoints as
    Array<Record<string, any>> | undefined;
  if (!selectedProductId.value) return list ?? [];
  return list?.filter((w) => w.productId === selectedProductId.value) ?? [];
});

async function loadDeliveries() {
  loadingDeliveries.value = true;
  try {
    deliveries.value = (await admin.fetchWebhookDeliveries(
      selectedProductId.value
        ? { productId: selectedProductId.value }
        : undefined,
    )) as Array<Record<string, any>>;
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

watch(selectedProductId, () => {
  void loadDeliveries();
});

onMounted(() => {
  void loadDeliveries();
});
</script>

<template>
  <div class="space-y-6">
    <div
      class="flex flex-col sm:flex-row sm:items-center justify-between gap-4"
    >
      <AppPageHeader
        :title="t('admin.sections.keys')"
        :info="t('admin.keys.info')"
      />

      <div class="flex items-center gap-2 shrink-0">
        <span class="text-xs text-muted">
          {{ t("admin.filterByProduct") }}:
        </span>
        <USelect
          v-model="selectedProductId"
          :items="productOptions"
          class="w-48 sm:w-56"
          size="xs"
        />
      </div>
    </div>

    <AdminDataTable
      section="keys"
      :rows="filteredKeys"
      :default-values="
        selectedProductId ? { productId: selectedProductId } : undefined
      "
    />

    <AdminDataTable
      section="webhookEndpoints"
      :rows="filteredWebhooks"
      :default-values="
        selectedProductId ? { productId: selectedProductId } : undefined
      "
    />

    <AppSection :title="t('admin.webhooks.deliveriesTitle')">
      <template #actions>
        <div class="flex items-center gap-2">
          <UButton
            color="neutral"
            variant="soft"
            size="xs"
            icon="i-lucide-refresh-cw"
            :loading="loadingDeliveries"
            @click="loadDeliveries"
          >
            {{ t("admin.webhooks.refresh") }}
          </UButton>
          <UButton
            color="neutral"
            variant="ghost"
            size="xs"
            :icon="
              showDeliveries ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'
            "
            @click="showDeliveries = !showDeliveries"
          />
        </div>
      </template>

      <div v-if="showDeliveries">
        <p
          v-if="!loadingDeliveries && deliveries.length === 0"
          class="text-sm text-muted py-4"
        >
          {{ t("admin.webhooks.noDeliveries") }}
        </p>

        <div v-else class="overflow-x-auto">
          <table class="w-full text-sm">
            <thead>
              <tr class="border-b border-default text-left text-xs text-muted">
                <th class="py-2 pr-4 font-medium">
                  {{ t("admin.webhooks.eventType") }}
                </th>
                <th class="py-2 pr-4 font-medium">
                  {{ t("admin.fields.url") }}
                </th>
                <th class="py-2 pr-4 font-medium">
                  {{ t("admin.webhooks.deliveryStatus") }}
                </th>
                <th class="py-2 pr-4 font-medium">
                  {{ t("admin.webhooks.attempts") }}
                </th>
                <th class="py-2 pr-4 font-medium">
                  {{ t("admin.webhooks.lastError") }}
                </th>
                <th class="py-2 pr-4 font-medium">
                  {{ t("admin.fields.createdAt") }}
                </th>
                <th class="py-2 text-right font-medium" />
              </tr>
            </thead>
            <tbody class="divide-y divide-default">
              <tr v-for="row in deliveries" :key="String(row.id)">
                <td class="py-2 pr-4 font-mono text-xs">
                  {{ row.event?.type ?? "—" }}
                </td>
                <td class="py-2 pr-4 max-w-xs truncate text-xs text-muted">
                  {{ row.endpoint?.url ?? "—" }}
                </td>
                <td class="py-2 pr-4">
                  <UBadge
                    :color="statusColor(String(row.status))"
                    variant="subtle"
                    size="xs"
                  >
                    {{ row.status }}
                  </UBadge>
                </td>
                <td class="py-2 pr-4 tabular-nums">
                  {{ row.attempts }}
                </td>
                <td
                  class="py-2 pr-4 max-w-xs truncate text-xs text-muted"
                  :title="row.lastError ? String(row.lastError) : undefined"
                >
                  {{ row.lastError ?? "—" }}
                </td>
                <td class="py-2 pr-4 text-xs text-muted whitespace-nowrap">
                  {{ formatDate(row.createdAt) }}
                </td>
                <td class="py-2 text-right whitespace-nowrap">
                  <UButton
                    v-if="row.status === 'failed' || row.status === 'dead'"
                    color="warning"
                    variant="soft"
                    size="xs"
                    icon="i-lucide-rotate-cw"
                    :loading="admin.busy"
                    @click="handleRetry(String(row.id))"
                  >
                    {{ t("admin.webhooks.retryDelivery") }}
                  </UButton>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </AppSection>
  </div>
</template>
