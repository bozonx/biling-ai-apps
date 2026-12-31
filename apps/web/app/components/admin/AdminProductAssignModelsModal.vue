<script setup lang="ts">
import {
  buildUnassignedCatalogModels,
  computeProductRelevantProviders,
  DEFAULT_NEW_MODEL_WINDOW_DAYS,
  type UnassignedCatalogModelItem,
} from "~/utils/model-helpers";
import { aiModelKinds, aiModelStatuses } from "~/utils/admin-locale-keys";
import { localeKeyFor } from "~/utils/locale-keys";

const ALL_FILTER = "__all__";

const props = defineProps<{
  productId: string;
  productModels: Array<Record<string, any>>;
  providerCredentials?: Array<Record<string, any>>;
}>();

const isOpen = defineModel<boolean>("open", { default: false });

const { t } = useI18n();
const toast = useToast();
const admin = useAdminStore();

const search = ref("");
const selectedProvider = ref<string>(ALL_FILTER);
const selectedKind = ref<string>(ALL_FILTER);
const onlyProductProviders = ref(false);
const onlyNew = ref(false);
const includeDeprecatedAndUnpriced = ref(false);

const selectedIds = ref<Set<string>>(new Set());
const showBatchOptions = ref(false);
const batchIsActive = ref(true);
const batchRequiresText = ref("{}");

const quickAddingId = ref<string | null>(null);
const isBatchSubmitting = ref(false);
const formError = ref("");

const isBusy = computed(
  () => quickAddingId.value !== null || isBatchSubmitting.value,
);

const modelsById = computed(() => {
  const map = new Map<string, Record<string, any>>();
  const list = admin.catalog.aiModels as Array<Record<string, any>> | undefined;
  for (const m of list ?? []) {
    if (m.id) map.set(String(m.id), m);
  }
  return map;
});

const relevantProviders = computed(() =>
  computeProductRelevantProviders(
    props.providerCredentials ?? [],
    props.productModels,
    modelsById.value,
  ),
);

const unassignedModels = computed<UnassignedCatalogModelItem[]>(() =>
  buildUnassignedCatalogModels({
    aiModels: (admin.catalog.aiModels as Array<Record<string, any>>) ?? [],
    productModels: props.productModels,
    modelPrices:
      (admin.catalog.modelPrices as Array<Record<string, any>>) ?? [],
    relevantProviders: relevantProviders.value,
  }),
);

const productProviderCount = computed(
  () => unassignedModels.value.filter((m) => m.isProductProvider).length,
);

const newModelsCount = computed(
  () =>
    unassignedModels.value.filter(
      (m) => m.isNew && m.status === "active" && m.hasPublishedPrice,
    ).length,
);

const hiddenDeprecatedOrUnpricedCount = computed(
  () =>
    unassignedModels.value.filter((m) => {
      if (onlyProductProviders.value && !m.isProductProvider) return false;
      if (onlyNew.value && !m.isNew) return false;
      return m.status === "deprecated" || !m.hasPublishedPrice;
    }).length,
);

const providerOptions = computed(() => {
  const providers = Array.from(
    new Set(unassignedModels.value.map((m) => m.provider).filter(Boolean)),
  ).sort();
  return [
    {
      label: t("admin.productDetail.aiEconomy.assignModal.allProviders"),
      value: ALL_FILTER,
    },
    ...providers.map((p) => ({ label: p, value: p })),
  ];
});

const kindOptions = computed(() => {
  const kinds = Array.from(
    new Set(unassignedModels.value.map((m) => m.kind).filter(Boolean)),
  ).sort();
  return [
    {
      label: t("admin.productDetail.aiEconomy.assignModal.allKinds"),
      value: ALL_FILTER,
    },
    ...kinds.map((k) => ({
      label: t(localeKeyFor(aiModelKinds, k)),
      value: k,
    })),
  ];
});

const filteredModels = computed(() => {
  const query = search.value.trim().toLowerCase();
  return unassignedModels.value.filter((m) => {
    if (onlyProductProviders.value && !m.isProductProvider) return false;
    if (onlyNew.value && !m.isNew) return false;
    if (
      !includeDeprecatedAndUnpriced.value &&
      (m.status === "deprecated" || !m.hasPublishedPrice)
    ) {
      return false;
    }
    if (
      selectedProvider.value !== ALL_FILTER &&
      m.provider !== selectedProvider.value
    ) {
      return false;
    }
    if (selectedKind.value !== ALL_FILTER && m.kind !== selectedKind.value) {
      return false;
    }
    if (query) {
      const hay =
        `${m.provider} ${m.model} ${m.variant} ${m.displayName ?? ""}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });
});

const allFilteredSelected = computed(() => {
  if (filteredModels.value.length === 0) return false;
  return filteredModels.value.every((m) => selectedIds.value.has(m.id));
});

const hasActiveFilters = computed(
  () =>
    search.value.trim() !== "" ||
    selectedProvider.value !== ALL_FILTER ||
    selectedKind.value !== ALL_FILTER ||
    onlyProductProviders.value ||
    onlyNew.value ||
    includeDeprecatedAndUnpriced.value,
);

function resetStateOnOpen() {
  search.value = "";
  selectedProvider.value = ALL_FILTER;
  selectedKind.value = ALL_FILTER;
  const hasRelevantReady = unassignedModels.value.some(
    (m) => m.isProductProvider && m.status === "active" && m.hasPublishedPrice,
  );
  onlyProductProviders.value =
    relevantProviders.value.size > 0 && hasRelevantReady;
  onlyNew.value = false;
  includeDeprecatedAndUnpriced.value = false;
  selectedIds.value = new Set();
  showBatchOptions.value = false;
  batchIsActive.value = true;
  batchRequiresText.value = "{}";
  formError.value = "";
}

function resetFilters() {
  search.value = "";
  selectedProvider.value = ALL_FILTER;
  selectedKind.value = ALL_FILTER;
  onlyProductProviders.value = false;
  onlyNew.value = false;
  includeDeprecatedAndUnpriced.value = true;
}

watch(isOpen, (open) => {
  if (open) {
    resetStateOnOpen();
  }
});

// Keep selectedIds clean if items are assigned or removed from catalog
watch(unassignedModels, (list) => {
  const available = new Set(list.map((m) => m.id));
  const next = new Set<string>();
  let changed = false;
  for (const id of selectedIds.value) {
    if (available.has(id)) {
      next.add(id);
    } else {
      changed = true;
    }
  }
  if (changed) {
    selectedIds.value = next;
  }
});

function toggleModel(modelId: string, checked: boolean) {
  const next = new Set(selectedIds.value);
  if (checked) next.add(modelId);
  else next.delete(modelId);
  selectedIds.value = next;
}

function toggleAllFiltered(checked: boolean) {
  const next = new Set(selectedIds.value);
  for (const m of filteredModels.value) {
    if (checked) next.add(m.id);
    else next.delete(m.id);
  }
  selectedIds.value = next;
}

function clearSelection() {
  selectedIds.value = new Set();
  showBatchOptions.value = false;
}

async function connectSingle(item: UnassignedCatalogModelItem) {
  if (isBusy.value) return;
  formError.value = "";
  quickAddingId.value = item.id;
  try {
    const ok = await admin.assignProductModelsBatch({
      productId: props.productId,
      modelIds: [item.id],
      isActive: true,
      requires: {},
    });
    if (!ok) {
      formError.value = admin.error ? t(admin.error) : t("admin.failed");
      return;
    }
    const next = new Set(selectedIds.value);
    next.delete(item.id);
    selectedIds.value = next;
    toast.add({
      title: t("admin.productDetail.aiEconomy.assignModal.toastSingleTitle"),
      description: `${item.provider} / ${item.model}`,
      color: "success",
    });
  } finally {
    quickAddingId.value = null;
  }
}

async function connectSelected() {
  if (isBusy.value || selectedIds.value.size === 0) return;

  let parsedRequires: Record<string, unknown> = {};
  const trimmed = batchRequiresText.value.trim();
  if (trimmed) {
    try {
      const parsed = JSON.parse(trimmed);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        formError.value = t(
          "admin.productDetail.aiEconomy.assignModal.errors.invalidRequiresJson",
        );
        return;
      }
      parsedRequires = parsed as Record<string, unknown>;
    } catch {
      formError.value = t(
        "admin.productDetail.aiEconomy.assignModal.errors.invalidRequiresJson",
      );
      return;
    }
  }

  const count = selectedIds.value.size;
  const modelIds = Array.from(selectedIds.value);

  formError.value = "";
  isBatchSubmitting.value = true;
  try {
    const ok = await admin.assignProductModelsBatch({
      productId: props.productId,
      modelIds,
      isActive: batchIsActive.value,
      requires: parsedRequires,
    });
    if (!ok) {
      formError.value = admin.error ? t(admin.error) : t("admin.failed");
      return;
    }
    clearSelection();
    toast.add({
      title: t("admin.productDetail.aiEconomy.assignModal.toastBatchTitle"),
      description: t(
        "admin.productDetail.aiEconomy.assignModal.toastBatchDesc",
        { count },
      ),
      color: "success",
    });
    if (unassignedModels.value.length === 0) {
      isOpen.value = false;
    }
  } finally {
    isBatchSubmitting.value = false;
  }
}
</script>

<template>
  <AppModal
    v-model:open="isOpen"
    :title="t('admin.productDetail.aiEconomy.assignModal.title')"
    :description="t('admin.productDetail.aiEconomy.assignModal.description')"
    size="2xl"
    :ui="{
      content: 'sm:max-w-5xl max-h-[90vh]',
      body: 'flex flex-col overflow-hidden',
    }"
    :prevent-close="isBusy"
  >
    <div class="flex flex-col min-h-0 flex-1 gap-3">
      <UAlert
        v-if="formError"
        color="error"
        variant="subtle"
        icon="i-lucide-alert-circle"
        :title="formError"
      />

      <div
        v-if="unassignedModels.length === 0"
        class="rounded-lg border border-dashed border-default px-6 py-12 text-center space-y-2"
      >
        <UIcon
          name="i-lucide-check-circle-2"
          class="size-8 text-success mx-auto"
        />
        <p class="text-sm font-medium text-highlighted">
          {{ t("admin.productDetail.aiEconomy.assignModal.emptyAllAssigned") }}
        </p>
      </div>

      <template v-else>
        <!-- Filters -->
        <div class="flex flex-col gap-2 shrink-0">
          <div class="grid grid-cols-1 sm:grid-cols-12 gap-2">
            <UInput
              v-model="search"
              icon="i-lucide-search"
              size="sm"
              class="sm:col-span-6"
              :placeholder="
                t('admin.productDetail.aiEconomy.assignModal.searchPlaceholder')
              "
            />
            <USelect
              v-model="selectedProvider"
              :items="providerOptions"
              size="sm"
              class="sm:col-span-3"
            />
            <USelect
              v-model="selectedKind"
              :items="kindOptions"
              size="sm"
              class="sm:col-span-3"
            />
          </div>

          <div class="flex flex-wrap items-center gap-2 text-xs">
            <UButton
              v-if="relevantProviders.size > 0"
              size="xs"
              :color="onlyProductProviders ? 'primary' : 'neutral'"
              :variant="onlyProductProviders ? 'soft' : 'outline'"
              icon="i-lucide-key-round"
              @click="onlyProductProviders = !onlyProductProviders"
            >
              {{
                t(
                  "admin.productDetail.aiEconomy.assignModal.onlyProductProviders",
                  { count: productProviderCount },
                )
              }}
            </UButton>

            <UButton
              size="xs"
              :color="onlyNew ? 'info' : 'neutral'"
              :variant="onlyNew ? 'soft' : 'outline'"
              icon="i-lucide-sparkles"
              @click="onlyNew = !onlyNew"
            >
              {{
                t("admin.productDetail.aiEconomy.assignModal.onlyNew", {
                  days: DEFAULT_NEW_MODEL_WINDOW_DAYS,
                  count: newModelsCount,
                })
              }}
            </UButton>

            <label
              class="inline-flex items-center gap-1.5 cursor-pointer text-muted select-none ml-auto"
            >
              <UCheckbox v-model="includeDeprecatedAndUnpriced" size="sm" />
              <span>
                {{
                  t(
                    "admin.productDetail.aiEconomy.assignModal.includeDeprecatedAndUnpriced",
                  )
                }}
              </span>
              <span
                v-if="
                  !includeDeprecatedAndUnpriced &&
                  hiddenDeprecatedOrUnpricedCount > 0
                "
                class="font-mono text-[11px]"
              >
                ({{ hiddenDeprecatedOrUnpricedCount }})
              </span>
            </label>
          </div>
        </div>

        <!-- Table -->
        <div
          v-if="filteredModels.length === 0"
          class="rounded-lg border border-dashed border-default px-6 py-10 text-center space-y-3"
        >
          <p class="text-sm text-muted">
            {{ t("admin.productDetail.aiEconomy.assignModal.emptyFiltered") }}
          </p>
          <UButton
            v-if="hasActiveFilters"
            color="neutral"
            variant="soft"
            size="xs"
            icon="i-lucide-rotate-ccw"
            @click="resetFilters"
          >
            {{ t("admin.productDetail.aiEconomy.assignModal.resetFilters") }}
          </UButton>
        </div>

        <div
          v-else
          class="border border-default rounded-lg overflow-auto min-h-0 flex-1"
        >
          <table class="w-full text-sm">
            <thead
              class="sticky top-0 z-10 bg-elevated border-b border-default text-left text-xs text-muted"
            >
              <tr>
                <th class="py-2 pl-3 pr-2 w-9">
                  <UCheckbox
                    :model-value="allFilteredSelected"
                    size="sm"
                    :aria-label="
                      t(
                        'admin.productDetail.aiEconomy.assignModal.selectAllFiltered',
                      )
                    "
                    @update:model-value="toggleAllFiltered(Boolean($event))"
                  />
                </th>
                <th class="py-2 px-3 font-medium">
                  {{
                    t("admin.productDetail.aiEconomy.assignModal.columns.model")
                  }}
                </th>
                <th class="py-2 px-3 font-medium">
                  {{
                    t("admin.productDetail.aiEconomy.assignModal.columns.kind")
                  }}
                </th>
                <th class="py-2 px-3 font-medium">
                  {{
                    t("admin.productDetail.aiEconomy.assignModal.columns.price")
                  }}
                </th>
                <th class="py-2 px-3 font-medium whitespace-nowrap">
                  {{
                    t("admin.productDetail.aiEconomy.assignModal.columns.added")
                  }}
                </th>
                <th class="py-2 px-3 font-medium text-right w-32" />
              </tr>
            </thead>
            <tbody class="divide-y divide-default">
              <tr
                v-for="item in filteredModels"
                :key="item.id"
                class="hover:bg-muted/30 transition-colors"
                :class="selectedIds.has(item.id) ? 'bg-primary/5' : ''"
              >
                <td class="py-2.5 pl-3 pr-2 align-top">
                  <UCheckbox
                    :model-value="selectedIds.has(item.id)"
                    size="sm"
                    :disabled="isBusy"
                    @update:model-value="toggleModel(item.id, Boolean($event))"
                  />
                </td>
                <td class="py-2.5 px-3 align-top">
                  <div class="flex flex-col gap-0.5">
                    <div class="flex flex-wrap items-center gap-1.5">
                      <span class="font-medium text-highlighted break-all">
                        {{ item.provider }} / {{ item.model }}
                      </span>
                      <UBadge
                        v-if="item.isNew"
                        color="info"
                        variant="subtle"
                        size="xs"
                      >
                        {{
                          t(
                            "admin.productDetail.aiEconomy.assignModal.newBadge",
                          )
                        }}
                      </UBadge>
                      <UBadge
                        v-if="item.status === 'deprecated'"
                        color="warning"
                        variant="subtle"
                        size="xs"
                      >
                        {{ t(localeKeyFor(aiModelStatuses, item.status)) }}
                      </UBadge>
                      <UBadge
                        v-if="!item.hasPublishedPrice"
                        color="warning"
                        variant="outline"
                        size="xs"
                      >
                        {{
                          t("admin.productDetail.aiEconomy.noPublishedPrice")
                        }}
                      </UBadge>
                    </div>
                    <div
                      class="flex flex-wrap items-center gap-2 text-xs text-muted"
                    >
                      <span class="font-mono">{{ item.variant }}</span>
                      <span v-if="item.displayName" class="truncate max-w-xs">
                        {{ item.displayName }}
                      </span>
                    </div>
                  </div>
                </td>
                <td class="py-2.5 px-3 align-top">
                  <UBadge color="neutral" variant="subtle" size="xs">
                    {{ t(localeKeyFor(aiModelKinds, item.kind)) }}
                  </UBadge>
                </td>
                <td class="py-2.5 px-3 align-top font-mono text-xs text-muted">
                  {{ item.priceSummary }}
                </td>
                <td
                  class="py-2.5 px-3 align-top text-xs text-muted whitespace-nowrap"
                >
                  <AppDateTime v-if="item.createdAt" :value="item.createdAt" />
                  <span v-else>—</span>
                </td>
                <td class="py-2.5 px-3 align-top text-right whitespace-nowrap">
                  <UButton
                    color="primary"
                    variant="soft"
                    size="xs"
                    icon="i-lucide-plus"
                    :loading="quickAddingId === item.id"
                    :disabled="isBusy && quickAddingId !== item.id"
                    @click="connectSingle(item)"
                  >
                    {{
                      t("admin.productDetail.aiEconomy.assignModal.connectOne")
                    }}
                  </UButton>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <!-- Sticky batch footer -->
        <div
          v-if="selectedIds.size > 0"
          class="shrink-0 rounded-lg border border-default bg-muted/20 p-3 space-y-3"
        >
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex flex-wrap items-center gap-2 text-xs">
              <span class="font-semibold text-highlighted">
                {{
                  t("admin.productDetail.aiEconomy.assignModal.selectedCount", {
                    count: selectedIds.size,
                  })
                }}
              </span>
              <UButton
                color="neutral"
                variant="ghost"
                size="xs"
                :disabled="isBusy"
                @click="clearSelection"
              >
                {{
                  t("admin.productDetail.aiEconomy.assignModal.clearSelection")
                }}
              </UButton>
              <UButton
                color="neutral"
                variant="outline"
                size="xs"
                :icon="
                  showBatchOptions
                    ? 'i-lucide-chevron-up'
                    : 'i-lucide-sliders-horizontal'
                "
                :disabled="isBusy"
                @click="showBatchOptions = !showBatchOptions"
              >
                {{
                  t("admin.productDetail.aiEconomy.assignModal.batchOptions")
                }}
              </UButton>
            </div>

            <UButton
              color="primary"
              size="sm"
              icon="i-lucide-check"
              :loading="isBatchSubmitting"
              :disabled="isBusy && !isBatchSubmitting"
              @click="connectSelected"
            >
              {{
                t("admin.productDetail.aiEconomy.assignModal.connectSelected", {
                  count: selectedIds.size,
                })
              }}
            </UButton>
          </div>

          <div
            v-if="showBatchOptions"
            class="grid grid-cols-1 md:grid-cols-12 gap-3 pt-2 border-t border-default/60"
          >
            <UFormField
              :label="t('admin.fields.requires')"
              :help="t('admin.routes.requiresHelp')"
              class="md:col-span-8"
            >
              <AdminRequirementsEditor
                v-model="batchRequiresText"
                :product-id="productId"
              />
            </UFormField>

            <div class="md:col-span-4 flex flex-col justify-end">
              <div
                class="flex items-center justify-between rounded-lg border border-default bg-default px-3 py-2.5"
              >
                <div class="pr-2">
                  <div class="text-xs font-semibold">
                    {{
                      t("admin.productDetail.aiEconomy.assignModal.activeLabel")
                    }}
                  </div>
                  <div class="text-[11px] text-muted">
                    {{
                      t("admin.productDetail.aiEconomy.assignModal.activeDesc")
                    }}
                  </div>
                </div>
                <USwitch v-model="batchIsActive" />
              </div>
            </div>
          </div>
        </div>
      </template>
    </div>
  </AppModal>
</template>
