<script setup lang="ts">
import {
  getModelPriceSummary,
  getAssignedProductsForModel,
} from "~/utils/model-helpers";
import { AI_MODEL_KINDS, isGatewayModelExecutable } from "@billing/contracts";

definePageMeta({ layout: "admin" });

const { t } = useI18n();
useHead({ title: () => t("admin.nav.models") });

const admin = useAdminStore();

const searchQuery = ref("");
const selectedKind = ref("all");
const selectedProvider = ref("all");

const isCreateModalOpen = ref(false);
const isPricingSyncModalOpen = ref(false);

const allModels = computed(() => {
  return (admin.catalog.aiModels ?? []) as Array<Record<string, any>>;
});

const allModelPrices = computed(() => {
  return (admin.catalog.modelPrices ?? []) as Array<Record<string, any>>;
});

const allProductModels = computed(() => {
  return (admin.catalog.productAiModels ?? []) as Array<Record<string, any>>;
});

const allProducts = computed(() => {
  return (admin.catalog.products ?? []) as Array<Record<string, any>>;
});

// Filter Options
const kindOptions = computed(() => [
  { label: t("admin.routes.allKinds"), value: "all" },
  ...AI_MODEL_KINDS.map((k) => ({
    label: t(localeKeyFor(aiModelKinds, k)),
    value: k,
  })),
]);

const providerOptions = computed(() => {
  const providers = Array.from(
    new Set(allModels.value.map((m) => m.provider)),
  ).sort();
  return [
    { label: t("admin.routes.allProviders"), value: "all" },
    ...providers.map((p) => ({ label: p, value: p })),
  ];
});

// Filtered Models
const filteredModels = computed(() => {
  return allModels.value.filter((m) => {
    if (selectedKind.value !== "all" && m.kind !== selectedKind.value) {
      return false;
    }
    if (
      selectedProvider.value !== "all" &&
      m.provider !== selectedProvider.value
    ) {
      return false;
    }
    if (searchQuery.value.trim()) {
      const q = searchQuery.value.toLowerCase().trim();
      const matchModel = String(m.model || "")
        .toLowerCase()
        .includes(q);
      const matchProvider = String(m.provider || "")
        .toLowerCase()
        .includes(q);
      const matchVariant = String(m.variant || "")
        .toLowerCase()
        .includes(q);
      if (!matchModel && !matchProvider && !matchVariant) return false;
    }
    return true;
  });
});

function isModelGatewayExecutable(m: Record<string, any>): boolean {
  return isGatewayModelExecutable({
    provider: String(m.provider ?? ""),
    kind: String(m.kind ?? ""),
    variant: String(m.variant ?? ""),
  });
}
</script>

<template>
  <div class="space-y-6">
    <AppPageHeader
      :title="t('admin.nav.models')"
      :info="t('admin.routes.info')"
    >
      <template #actions>
        <UButton
          v-if="admin.can('catalog:write')"
          color="neutral"
          variant="soft"
          icon="i-lucide-refresh-cw"
          size="sm"
          @click="isPricingSyncModalOpen = true"
        >
          {{ t("admin.routes.pricingSync.openButton") }}
        </UButton>
        <UButton
          color="primary"
          icon="i-lucide-plus"
          size="sm"
          @click="isCreateModalOpen = true"
        >
          {{ t("admin.routes.createRoute") }}
        </UButton>
      </template>
    </AppPageHeader>

    <!-- Main Card & Filters -->
    <UCard :ui="{ body: 'p-0' }">
      <template #header>
        <div
          class="flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
          <div class="flex items-center gap-2">
            <h2 class="font-semibold text-base">
              {{ t("admin.sections.aiModels") }}
            </h2>
            <UBadge color="neutral" variant="subtle" size="sm">
              {{ filteredModels.length }}
            </UBadge>
          </div>

          <div class="flex flex-wrap items-center gap-2">
            <UInput
              v-model="searchQuery"
              icon="i-lucide-search"
              size="xs"
              :placeholder="t('admin.routes.searchPlaceholder')"
              class="w-48 sm:w-60"
            />
            <USelect
              v-model="selectedKind"
              :items="kindOptions"
              size="xs"
              class="w-36"
            />
            <USelect
              v-if="providerOptions.length > 2"
              v-model="selectedProvider"
              :items="providerOptions"
              size="xs"
              class="w-36"
            />
          </div>
        </div>
      </template>

      <!-- Routes Table -->
      <div class="overflow-x-auto">
        <table class="w-full text-left text-sm">
          <thead class="bg-muted/40 text-muted font-medium text-xs">
            <tr>
              <th class="px-4 py-3 whitespace-nowrap">
                {{ t("admin.routes.colModel") }}
              </th>
              <th class="px-4 py-3 whitespace-nowrap">
                {{ t("admin.fields.kind") }}
              </th>
              <th class="px-4 py-3 whitespace-nowrap">
                {{ t("admin.fields.variant") }}
              </th>
              <th class="px-4 py-3 whitespace-nowrap">
                {{ t("admin.routes.colCostRate") }}
              </th>
              <th class="px-4 py-3 whitespace-nowrap">
                {{ t("admin.routes.colProducts") }}
              </th>
              <th class="w-px px-4 py-3 text-right whitespace-nowrap" />
            </tr>
          </thead>
          <tbody class="divide-y divide-default">
            <tr v-if="filteredModels.length === 0">
              <td colspan="6" class="px-4 py-10 text-center text-muted text-sm">
                {{ t("common.noData") }}
              </td>
            </tr>
            <tr
              v-for="aiModel in filteredModels"
              :key="aiModel.id"
              class="hover:bg-muted/20 transition-colors"
            >
              <!-- Model & Provider -->
              <td class="px-4 py-3">
                <div>
                  <div class="flex items-center gap-1.5">
                    <span class="font-semibold font-mono text-xs">
                      {{ aiModel.provider }}/{{ aiModel.model }}
                    </span>
                    <AppCopyValue
                      :value="`${aiModel.provider}/${aiModel.model}`"
                      icon-only
                    />
                    <UBadge
                      v-if="aiModel.status && aiModel.status !== 'active'"
                      :color="
                        aiModel.status === 'deprecated' ? 'warning' : 'error'
                      "
                      variant="subtle"
                      size="xs"
                    >
                      {{ t(localeKeyFor(aiModelStatuses, aiModel.status)) }}
                    </UBadge>
                  </div>
                  <div
                    v-if="
                      aiModel.displayName ||
                      aiModel.contextWindowTokens ||
                      aiModel.canUseImages ||
                      aiModel.canUseAudio ||
                      aiModel.canUseVideo ||
                      aiModel.canUsePdf ||
                      aiModel.canUseTools ||
                      aiModel.supportsReasoning ||
                      aiModel.supportsStructuredOutput ||
                      aiModel.supportsWebSearch ||
                      aiModel.supportsDiarization
                    "
                    class="flex flex-wrap items-center gap-1.5 mt-0.5 text-[11px] text-muted"
                  >
                    <span v-if="aiModel.displayName">{{
                      aiModel.displayName
                    }}</span>
                    <span v-if="aiModel.contextWindowTokens" class="font-mono">
                      {{ Math.round(aiModel.contextWindowTokens / 1000) }}k ctx
                    </span>
                    <UBadge
                      v-if="aiModel.canUseImages"
                      color="neutral"
                      variant="subtle"
                      size="xs"
                      class="text-[10px]"
                    >
                      {{ t("admin.routes.capImages") }}
                    </UBadge>
                    <UBadge
                      v-if="aiModel.canUseAudio"
                      color="neutral"
                      variant="subtle"
                      size="xs"
                      class="text-[10px]"
                    >
                      {{ t("admin.routes.capAudio") }}
                    </UBadge>
                    <UBadge
                      v-if="aiModel.canUseVideo"
                      color="neutral"
                      variant="subtle"
                      size="xs"
                      class="text-[10px]"
                    >
                      {{ t("admin.routes.capVideo") }}
                    </UBadge>
                    <UBadge
                      v-if="aiModel.canUsePdf"
                      color="neutral"
                      variant="subtle"
                      size="xs"
                      class="text-[10px]"
                    >
                      {{ t("admin.routes.capPdf") }}
                    </UBadge>
                    <UBadge
                      v-if="aiModel.canUseTools"
                      color="neutral"
                      variant="subtle"
                      size="xs"
                      class="text-[10px]"
                    >
                      {{ t("admin.routes.capTools") }}
                    </UBadge>
                    <UBadge
                      v-if="aiModel.supportsReasoning"
                      color="neutral"
                      variant="subtle"
                      size="xs"
                      class="text-[10px]"
                    >
                      {{ t("admin.routes.capReasoning") }}
                    </UBadge>
                    <UBadge
                      v-if="aiModel.supportsStructuredOutput"
                      color="neutral"
                      variant="subtle"
                      size="xs"
                      class="text-[10px]"
                    >
                      {{ t("admin.routes.capStructuredOutput") }}
                    </UBadge>
                    <UBadge
                      v-if="aiModel.supportsWebSearch"
                      color="neutral"
                      variant="subtle"
                      size="xs"
                      class="text-[10px]"
                    >
                      {{ t("admin.routes.capWebSearch") }}
                    </UBadge>
                    <UBadge
                      v-if="aiModel.supportsDiarization"
                      color="neutral"
                      variant="subtle"
                      size="xs"
                      class="text-[10px]"
                    >
                      {{ t("admin.routes.capDiarization") }}
                    </UBadge>
                  </div>
                  <div class="text-[11px] text-muted font-mono">
                    ID: {{ aiModel.id.slice(0, 8) }}...
                  </div>
                </div>
              </td>

              <!-- Kind -->
              <td class="px-4 py-3 whitespace-nowrap">
                <div class="flex items-center gap-1.5">
                  <UBadge color="primary" variant="subtle" size="xs">
                    {{ aiModel.kind }}
                  </UBadge>
                  <UBadge
                    v-if="isModelGatewayExecutable(aiModel)"
                    color="info"
                    variant="outline"
                    size="xs"
                    class="text-[10px]"
                  >
                    {{ t("admin.routes.gatewayShort") }}
                  </UBadge>
                </div>
              </td>

              <!-- Variant -->
              <td class="px-4 py-3 whitespace-nowrap">
                <UBadge color="neutral" variant="outline" size="xs">
                  {{ aiModel.variant }}
                </UBadge>
              </td>

              <!-- Cost Rate -->
              <td class="px-4 py-3">
                <div class="space-y-0.5">
                  <div class="font-mono text-xs font-medium">
                    {{
                      getModelPriceSummary(aiModel.id, allModelPrices)
                        .formattedSummary
                    }}
                  </div>
                  <div class="flex items-center gap-1.5">
                    <UBadge
                      v-if="
                        getModelPriceSummary(aiModel.id, allModelPrices)
                          .version > 0
                      "
                      :color="
                        getModelPriceSummary(aiModel.id, allModelPrices)
                          .isPublished
                          ? 'success'
                          : 'warning'
                      "
                      variant="subtle"
                      size="xs"
                      class="text-[10px]"
                    >
                      {{
                        getModelPriceSummary(aiModel.id, allModelPrices)
                          .isPublished
                          ? `v${getModelPriceSummary(aiModel.id, allModelPrices).version}`
                          : `v${getModelPriceSummary(aiModel.id, allModelPrices).version} (${t("admin.routes.draft")})`
                      }}
                    </UBadge>
                    <span v-else class="text-[11px] text-muted">
                      {{ t("admin.routes.notConfigured") }}
                    </span>
                  </div>
                </div>
              </td>

              <!-- Assigned Products -->
              <td class="px-4 py-3">
                <div
                  v-if="
                    getAssignedProductsForModel(
                      aiModel.id,
                      allProductModels,
                      allProducts,
                    ).length > 0
                  "
                  class="flex flex-wrap gap-1"
                >
                  <UBadge
                    v-for="p in getAssignedProductsForModel(
                      aiModel.id,
                      allProductModels,
                      allProducts,
                    )"
                    :key="p.productId"
                    :color="p.isActive ? 'neutral' : 'warning'"
                    variant="subtle"
                    size="xs"
                    class="font-sans"
                  >
                    {{ p.name }}
                  </UBadge>
                </div>
                <span v-else class="text-xs text-muted">
                  {{ t("admin.routes.noProductsAssigned") }}
                </span>
              </td>

              <!-- Actions -->
              <td class="px-4 py-2 text-right whitespace-nowrap">
                <UButton
                  :to="`/admin/models/${aiModel.id}`"
                  color="neutral"
                  variant="ghost"
                  size="xs"
                  icon="i-lucide-arrow-right"
                  :title="t('common.moreInfo')"
                />
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </UCard>

    <!-- Create AI Model Modal -->
    <AdminEntityModal
      v-model:open="isCreateModalOpen"
      action="aiModel"
      mode="create"
      @success="admin.load()"
    />

    <!-- Pricing Sync Modal -->
    <AdminModelPricingSyncModal
      v-model:open="isPricingSyncModalOpen"
      @success="admin.load()"
    />
  </div>
</template>
