<script setup lang="ts">
import {
  getRoutePriceSummary,
  getAssignedProductsForRoute,
} from "~/utils/route-helpers";

definePageMeta({ layout: "admin" });

const { t } = useI18n();
useHead({ title: () => t("admin.nav.routes") });

const admin = useAdminStore();

const searchQuery = ref("");
const selectedKind = ref("all");
const selectedProvider = ref("all");

const isCreateModalOpen = ref(false);

const allRoutes = computed(() => {
  return (admin.catalog.routes ?? []) as Array<Record<string, any>>;
});

const allRoutePrices = computed(() => {
  return (admin.catalog.routePrices ?? []) as Array<Record<string, any>>;
});

const allProductRoutes = computed(() => {
  return (admin.catalog.productRoutes ?? []) as Array<Record<string, any>>;
});

const allProducts = computed(() => {
  return (admin.catalog.products ?? []) as Array<Record<string, any>>;
});

// Filter Options
const kindOptions = computed(() => [
  { label: t("admin.routes.allKinds"), value: "all" },
  { label: "LLM (Language)", value: "llm" },
  { label: "STT (Speech)", value: "stt" },
  { label: "TTS (Voice)", value: "tts" },
  { label: "Image", value: "image" },
  { label: "Video", value: "video" },
  { label: "Embeddings", value: "embed" },
]);

const providerOptions = computed(() => {
  const providers = Array.from(
    new Set(allRoutes.value.map((r) => r.provider)),
  ).sort();
  return [
    { label: t("admin.routes.allProviders"), value: "all" },
    ...providers.map((p) => ({ label: p, value: p })),
  ];
});

// Filtered Routes
const filteredRoutes = computed(() => {
  return allRoutes.value.filter((r) => {
    if (selectedKind.value !== "all" && r.kind !== selectedKind.value) {
      return false;
    }
    if (
      selectedProvider.value !== "all" &&
      r.provider !== selectedProvider.value
    ) {
      return false;
    }
    if (searchQuery.value.trim()) {
      const q = searchQuery.value.toLowerCase().trim();
      const matchModel = String(r.model || "")
        .toLowerCase()
        .includes(q);
      const matchProvider = String(r.provider || "")
        .toLowerCase()
        .includes(q);
      const matchVariant = String(r.variant || "")
        .toLowerCase()
        .includes(q);
      if (!matchModel && !matchProvider && !matchVariant) return false;
    }
    return true;
  });
});

function openRoute(routeId: string) {
  navigateTo(`/admin/routes/${routeId}`);
}
</script>

<template>
  <div class="space-y-6">
    <AppPageHeader
      :title="t('admin.nav.routes')"
      :info="t('admin.routes.info')"
    >
      <template #actions>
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
              {{ t("admin.sections.routes") }}
            </h2>
            <UBadge color="neutral" variant="subtle" size="sm">
              {{ filteredRoutes.length }}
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
            </tr>
          </thead>
          <tbody class="divide-y divide-default">
            <tr v-if="filteredRoutes.length === 0">
              <td colspan="5" class="px-4 py-10 text-center text-muted text-sm">
                {{ t("common.noData") }}
              </td>
            </tr>
            <tr
              v-for="route in filteredRoutes"
              :key="route.id"
              tabindex="0"
              class="hover:bg-muted/20 focus-visible:bg-muted/20 focus-visible:outline-none transition-colors cursor-pointer"
              @click="openRoute(route.id)"
              @keydown.enter="openRoute(route.id)"
              @keydown.space.prevent="openRoute(route.id)"
            >
              <!-- Model & Provider -->
              <td class="px-4 py-3">
                <div>
                  <div class="font-semibold text-highlighted font-mono text-xs">
                    {{ route.provider }}/{{ route.model }}
                  </div>
                  <div class="text-[11px] text-muted font-mono">
                    ID: {{ route.id.slice(0, 8) }}...
                  </div>
                </div>
              </td>

              <!-- Kind -->
              <td class="px-4 py-3 whitespace-nowrap">
                <UBadge color="primary" variant="subtle" size="xs">
                  {{ route.kind }}
                </UBadge>
              </td>

              <!-- Variant -->
              <td class="px-4 py-3 whitespace-nowrap">
                <UBadge color="neutral" variant="outline" size="xs">
                  {{ route.variant }}
                </UBadge>
              </td>

              <!-- Cost Rate -->
              <td class="px-4 py-3">
                <div class="space-y-0.5">
                  <div class="font-mono text-xs font-medium">
                    {{
                      getRoutePriceSummary(route.id, allRoutePrices)
                        .formattedSummary
                    }}
                  </div>
                  <div class="flex items-center gap-1.5">
                    <UBadge
                      v-if="
                        getRoutePriceSummary(route.id, allRoutePrices).version >
                        0
                      "
                      :color="
                        getRoutePriceSummary(route.id, allRoutePrices)
                          .isPublished
                          ? 'success'
                          : 'warning'
                      "
                      variant="subtle"
                      size="xs"
                      class="text-[10px]"
                    >
                      {{
                        getRoutePriceSummary(route.id, allRoutePrices)
                          .isPublished
                          ? `v${getRoutePriceSummary(route.id, allRoutePrices).version}`
                          : `v${getRoutePriceSummary(route.id, allRoutePrices).version} (${t("admin.routes.draft")})`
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
                    getAssignedProductsForRoute(
                      route.id,
                      allProductRoutes,
                      allProducts,
                    ).length > 0
                  "
                  class="flex flex-wrap gap-1"
                >
                  <UBadge
                    v-for="p in getAssignedProductsForRoute(
                      route.id,
                      allProductRoutes,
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
            </tr>
          </tbody>
        </table>
      </div>
    </UCard>

    <!-- Create Route Modal -->
    <AdminEntityModal
      v-model:open="isCreateModalOpen"
      action="route"
      mode="create"
      @success="admin.load()"
    />
  </div>
</template>
