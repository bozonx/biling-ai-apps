<script setup lang="ts" generic="Row = unknown">
import {
  adminSectionColumns,
  adminEditFieldDefinitions,
  sectionToActionMap,
  formatAdminCell,
} from "~/utils/admin-definitions";

import type { AdminFieldScope } from "~/utils/admin-field-config";
import { getAdminPlanPath } from "~/utils/admin-navigation";
import AdminSortableRow from "./AdminSortableRow.vue";

const props = withDefaults(
  defineProps<{
    section: string;
    rows?: Row[];
    columns?: string[];
    hideColumns?: string[];
    title?: string;
    createAction?: string;
    defaultValues?: Record<string, any>;
    lockedFields?: string[];
    scope?: AdminFieldScope;
    canCreate?: boolean;
    canEdit?: boolean;
    canDelete?: boolean;
    sortableRow?: (row: Row) => { id: string; label: string };
    sortingDisabled?: boolean;
  }>(),
  {
    rows: undefined,
    columns: undefined,
    hideColumns: undefined,
    title: undefined,
    createAction: undefined,
    defaultValues: undefined,
    lockedFields: undefined,
    scope: undefined,
    canCreate: undefined,
    canEdit: undefined,
    canDelete: undefined,
    sortableRow: undefined,
  },
);

const emit = defineEmits<{
  "webhook-tested": [];
}>();

const { t, locale } = useI18n();
const admin = useAdminStore();

const CREDIT_MILLI_COLUMNS = new Set([
  "creditsChargedMilli",
  "creditsMilli",
  "amountMilli",
  "minChargeMilli",
]);
const USD_NANOS_COLUMNS = new Set(["costNanos", "valueNanos", "marginNanos"]);
const NUMERIC_RIGHT_COLUMNS = new Set([
  ...CREDIT_MILLI_COLUMNS,
  ...USD_NANOS_COLUMNS,
  "requests",
  "creditValueMicros",
  "inputTokens",
  "outputTokens",
]);

function isNumericColumn(col: string): boolean {
  return NUMERIC_RIGHT_COLUMNS.has(col);
}

function isCreditMilliColumn(col: string): boolean {
  return CREDIT_MILLI_COLUMNS.has(col);
}

function isUsdNanosColumn(col: string): boolean {
  return USD_NANOS_COLUMNS.has(col);
}

function hasNumericValue(value: unknown): boolean {
  return value !== null && value !== undefined && value !== "";
}

function getMarginColorClass(col: string, value: unknown): string {
  if (col !== "marginNanos" || !hasNumericValue(value)) return "";
  const num = Number(value);
  if (num > 0) return "text-success";
  if (num < 0) return "text-error";
  return "";
}

function formatEnum(value: unknown): string {
  const str = String(value ?? "");
  if (!str) return "";
  return t(localeKeyFor(adminValues, str));
}

const lifecycle = useCatalogLifecycle();
const toast = useToast();
const lifecycleFilter = ref("all");
const lifecycleOptions = computed(() => [
  { value: "all", label: t("admin.lifecycle.allStates") },
  { value: "active", label: t("admin.lifecycle.activeEntries") },
  { value: "inactive", label: t("admin.lifecycle.inactiveEntries") },
]);

const lifecycleActions = {
  plans: ["updatePlan", "visibility", "archived", "unlisted"],
  creditPacks: ["updateCreditPack", "visibility", "archived", "unlisted"],
  products: ["updateProduct", "status", "disabled", "active"],
  aiModels: ["updateAiModel", "status", "disabled", "active"],
  features: ["updateFeature", "status", "disabled", "active"],
  webhookEndpoints: ["updateWebhookEndpoint", "status", "disabled", "active"],
  offers: ["updateOffer", "isActive", false, true],
  creditPackOffers: ["updateCreditPackOffer", "isActive", false, true],
  limitPolicies: ["updateLimitPolicy", "isActive", false, true],
  entitlementKeys: ["updateEntitlementKey", "deprecated", true, false],
  quotaKeys: ["updateQuotaKey", "deprecated", true, false],
} as const;
const lifecycleAction = computed(
  () => lifecycleActions[props.section as keyof typeof lifecycleActions],
);

function lifecycleValue(row: unknown): unknown {
  const config = lifecycleAction.value;
  if (!config) return undefined;
  const record = row as Record<string, unknown>;
  return config[1] === "deprecated"
    ? Boolean(record.deprecatedAt)
    : record[config[1]];
}

function isInactive(row: unknown) {
  const value = lifecycleValue(row);
  return (
    value === lifecycleAction.value?.[2] ||
    (props.section === "aiModels" && value === "deprecated")
  );
}

function lifecycleLabel(row: unknown) {
  if (lifecycleAction.value?.[1] === "deprecated")
    return isInactive(row)
      ? t("admin.lifecycle.reinstate")
      : t("admin.lifecycle.deprecate");
  if (lifecycleAction.value?.[1] === "visibility")
    return isInactive(row)
      ? t("admin.lifecycle.unarchive")
      : t("admin.lifecycle.archive");
  return isInactive(row)
    ? t("admin.lifecycle.enable")
    : t("admin.lifecycle.disable");
}

function changeLifecycle(row: unknown) {
  const config = lifecycleAction.value;
  const current = lifecycleValue(row);
  if (!config || (typeof current !== "string" && typeof current !== "boolean"))
    return;
  const [action, field, inactive, active] = config;
  void lifecycle.apply(
    String((row as Record<string, unknown>).id),
    action,
    field,
    current,
    isInactive(row) ? active : inactive,
    field !== "deprecated",
  );
}

const effectiveRows = computed(() => {
  const rows = props.rows ?? ((admin.catalog[props.section] ?? []) as Row[]);
  if (!lifecycleAction.value || lifecycleFilter.value === "all") return rows;
  return rows.filter(
    (row) => isInactive(row) === (lifecycleFilter.value === "inactive"),
  );
});

const effectiveColumns = computed(() => {
  const base =
    props.columns !== undefined
      ? props.columns
      : (adminSectionColumns[props.section] ?? []);
  if (!props.hideColumns?.length) return base;
  const hidden = new Set(props.hideColumns);
  return base.filter((col) => !hidden.has(col));
});

const sectionTitle = computed(() => {
  if (props.title) return props.title;
  return t(localeKeyFor(sectionTitles, props.section));
});

const effectiveAction = computed(() => {
  return props.createAction ?? sectionToActionMap[props.section];
});

const writePermission = computed(() => {
  if (props.section === "keys" || props.section === "webhookEndpoints") {
    return "integrations:write";
  }
  if (props.section === "tasks") {
    return "customers:write";
  }
  return "catalog:write";
});

const canWriteSection = computed(() => admin.can(writePermission.value));

const hasCreate = computed(() => {
  if (props.canCreate !== undefined) return props.canCreate;
  return Boolean(effectiveAction.value) && canWriteSection.value;
});

const hasEdit = computed(() => {
  if (props.canEdit !== undefined) return props.canEdit;
  return (
    Boolean(
      effectiveAction.value && adminEditFieldDefinitions[effectiveAction.value],
    ) && canWriteSection.value
  );
});

const hasDelete = computed(() => {
  if (props.section === "keys" || props.section === "quotaKeys") return false;
  if (props.canDelete !== undefined) return props.canDelete;
  return Boolean(effectiveAction.value) && canWriteSection.value;
});

const slots = useSlots();

const publishTarget = computed<"version" | "rate" | "markup" | "price" | null>(
  () => {
    if (props.section === "versions") return "version";
    if (props.section === "rates") return "rate";
    if (props.section === "markups") return "markup";
    if (props.section === "prices") return "price";
    return null;
  },
);

const isImmutablePublishedRow = (row: unknown): boolean => {
  if (
    !["versions", "rates", "markups", "prices", "modelPrices"].includes(
      props.section,
    )
  ) {
    return false;
  }
  return Boolean((row as Record<string, any>)?.publishedAt);
};

const hasBuiltInLifecycleActions = computed(() =>
  [
    "keys",
    "webhookEndpoints",
    "versions",
    "rates",
    "markups",
    "prices",
    "tasks",
  ].includes(props.section),
);

const COPYABLE_COLUMNS = new Set(["code", "key", "url", "prefix"]);

function canEditRow(row: unknown): boolean {
  return !getDetailLink(row) && hasEdit.value && !isImmutablePublishedRow(row);
}

const hasRowActions = computed(
  () =>
    ["products", "plans", "aiModels", "features"].includes(props.section) ||
    hasEdit.value ||
    hasBuiltInLifecycleActions.value ||
    Boolean(lifecycleAction.value) ||
    Boolean(slots["row-actions"]),
);

// Modal states
const isEntityModalOpen = ref(false);
const modalMode = ref<"create" | "edit">("create");
const selectedRow = ref<Record<string, any>>({});

const isDeleteConfirmOpen = ref(false);
const rowToDelete = ref<Record<string, any> | null>(null);

// Lifecycle action modal states
const isPublishModalOpen = ref(false);
const publishRow = ref<Record<string, any> | null>(null);
const publishEffectiveFrom = ref("");
const lifecycleError = ref("");

const isEndVersionModalOpen = ref(false);
const endVersionRow = ref<Record<string, any> | null>(null);
const endVersionEffectiveTo = ref("");

const isRevokeKeyConfirmOpen = ref(false);
const keyToRevoke = ref<Record<string, any> | null>(null);

const isRotateWebhookConfirmOpen = ref(false);
const webhookToRotate = ref<Record<string, any> | null>(null);
const webhookFeedback = ref<{
  color: "success" | "error";
  title: string;
  description?: string;
} | null>(null);

const isRevokeVersionConfirmOpen = ref(false);
const versionToRevoke = ref<Record<string, any> | null>(null);

function defaultFutureIso(offsetMs = 60_000): string {
  return new Date(Date.now() + offsetMs).toISOString();
}

function openPublishModal(row: unknown) {
  publishRow.value = (row as Record<string, any>) ?? null;
  publishEffectiveFrom.value = defaultFutureIso(60_000);
  lifecycleError.value = "";
  isPublishModalOpen.value = true;
}

async function confirmPublish() {
  if (!publishRow.value?.id || !publishTarget.value) return;
  lifecycleError.value = "";
  const effectiveFrom = publishEffectiveFrom.value || defaultFutureIso(60_000);
  const ok = await admin.executeAction(
    "publish",
    ["target", "id", "effectiveFrom"],
    {
      target: publishTarget.value,
      id: publishRow.value.id,
      effectiveFrom,
    },
  );
  if (ok) {
    isPublishModalOpen.value = false;
    publishRow.value = null;
  } else {
    lifecycleError.value = admin.error ? t(admin.error) : t("admin.failed");
  }
}

function openEndVersionModal(row: unknown) {
  endVersionRow.value = (row as Record<string, any>) ?? null;
  endVersionEffectiveTo.value =
    (row as Record<string, any>)?.effectiveTo || defaultFutureIso(86_400_000);
  lifecycleError.value = "";
  isEndVersionModalOpen.value = true;
}

async function confirmEndVersion() {
  if (!endVersionRow.value?.id || !endVersionEffectiveTo.value) return;
  lifecycleError.value = "";
  const ok = await admin.executeAction("endVersion", ["id", "effectiveTo"], {
    id: endVersionRow.value.id,
    effectiveTo: endVersionEffectiveTo.value,
  });
  if (ok) {
    isEndVersionModalOpen.value = false;
    endVersionRow.value = null;
  } else {
    lifecycleError.value = admin.error ? t(admin.error) : t("admin.failed");
  }
}

function openRevokeKeyConfirm(row: unknown) {
  keyToRevoke.value = (row as Record<string, any>) ?? null;
  isRevokeKeyConfirmOpen.value = true;
}

function openRotateWebhookConfirm(row: unknown) {
  webhookToRotate.value = (row as Record<string, any>) ?? null;
  isRotateWebhookConfirmOpen.value = true;
}

async function confirmRotateWebhook() {
  if (!webhookToRotate.value?.id) return;
  webhookFeedback.value = null;
  const result = await admin.rotateWebhookSecret(webhookToRotate.value.id);
  if (result) {
    isRotateWebhookConfirmOpen.value = false;
    webhookToRotate.value = null;
  } else {
    webhookFeedback.value = {
      color: "error",
      title: admin.error ? t(admin.error) : t("admin.failed"),
    };
  }
}

async function triggerTestWebhook(row: unknown) {
  const r = row as Record<string, any>;
  if (!r?.id) return;
  webhookFeedback.value = null;
  const result = await admin.sendTestWebhook(r.id);
  if (!result) {
    webhookFeedback.value = {
      color: "error",
      title: admin.error ? t(admin.error) : t("admin.failed"),
    };
    return;
  }
  if (result.status === "delivered") {
    webhookFeedback.value = {
      color: "success",
      title: t("admin.lifecycle.testWebhookDelivered"),
    };
  } else {
    webhookFeedback.value = {
      color: "error",
      title: t("admin.lifecycle.testWebhookFailed"),
      description: result.lastError ?? undefined,
    };
  }
  emit("webhook-tested");
}

async function confirmRevokeKey() {
  if (!keyToRevoke.value?.id) return;
  const ok = await admin.executeAction("revokeKey", ["id"], {
    id: keyToRevoke.value.id,
  });
  if (ok) {
    isRevokeKeyConfirmOpen.value = false;
    keyToRevoke.value = null;
  }
}

function openRevokeVersionConfirm(row: unknown) {
  versionToRevoke.value = (row as Record<string, any>) ?? null;
  isRevokeVersionConfirmOpen.value = true;
}

async function confirmRevokeVersion() {
  if (!versionToRevoke.value?.id) return;
  const ok = await admin.executeAction("revokeVersion", ["id"], {
    id: versionToRevoke.value.id,
  });
  if (ok) {
    isRevokeVersionConfirmOpen.value = false;
    versionToRevoke.value = null;
  }
}

const providerTask = ref<unknown>(null);
const isProviderTaskConfirmOpen = computed({
  get: () => providerTask.value !== null,
  set: (value) => {
    if (!value) providerTask.value = null;
  },
});

function reviewTask(row: unknown) {
  if ((row as { kind?: string }).kind === "account_provider_erasure") {
    providerTask.value = row;
  } else {
    void resolveTask(row);
  }
}

async function resolveTask(
  row: unknown,
  status: "resolved" | "dismissed" = "resolved",
) {
  const r = row as Record<string, any>;
  if (!r?.id) return;
  const ok = await admin.executeAction("resolveTask", ["id", "status"], {
    id: r.id,
    status,
  });
  if (ok) providerTask.value = null;
  else toast.add({ title: t(admin.error), color: "error" });
}

function openCreateModal() {
  selectedRow.value = props.defaultValues ? { ...props.defaultValues } : {};
  modalMode.value = "create";
  isEntityModalOpen.value = true;
}

function findProduct(idOrCode: unknown): Record<string, any> | null {
  if (!idOrCode) return null;
  const list = admin.catalog.products as Array<Record<string, any>> | undefined;
  return list?.find((p) => p.id === idOrCode || p.code === idOrCode) ?? null;
}

function findPlan(planId: unknown): Record<string, any> | null {
  if (!planId) return null;
  const list = admin.catalog.plans as Array<Record<string, any>> | undefined;
  return list?.find((p) => p.id === planId) ?? null;
}

function getPlanVersionsSummary(planId: unknown): {
  count: number;
  latestVersion: number | null;
} {
  if (!planId) return { count: 0, latestVersion: null };
  const list = admin.catalog.versions as Array<Record<string, any>> | undefined;
  const matching = list?.filter((v) => v.planId === planId) ?? [];
  if (matching.length === 0) return { count: 0, latestVersion: null };

  let latestVersion: number | null = null;
  for (const item of matching) {
    const versionNum = Number(item.version);
    if (
      Number.isFinite(versionNum) &&
      (latestVersion === null || versionNum > latestVersion)
    ) {
      latestVersion = versionNum;
    }
  }
  return { count: matching.length, latestVersion };
}

function findAiModel(modelId: unknown): Record<string, any> | null {
  if (!modelId) return null;
  const list = admin.catalog.aiModels as Array<Record<string, any>> | undefined;
  return list?.find((m) => m.id === modelId) ?? null;
}

function getFeatureFixedPrice(featureId: unknown): Record<string, any> | null {
  if (!featureId) return null;
  const list = admin.catalog.prices as Array<Record<string, any>> | undefined;
  const matching = (list ?? []).filter((p) => p.featureId === featureId);
  if (matching.length === 0) return null;
  const published = matching.filter((p) => Boolean(p.publishedAt));
  const pool = published.length > 0 ? published : matching;
  return (
    [...pool].sort(
      (a, b) => Number(b.version || 0) - Number(a.version || 0),
    )[0] ?? null
  );
}

function formatFeatureFixedPrice(price: Record<string, any>): string {
  const credits = formatCredits(
    String(price.creditsMilli ?? "0"),
    locale.value,
  );
  const per = Number(price.per ?? 1);
  const unit = String(price.unit ?? "");
  if (unit) {
    return per > 1 ? `${credits} / ${per} ${unit}` : `${credits} / ${unit}`;
  }
  return credits;
}

function getPlanDetailLink(
  plan: Record<string, any> | null | undefined,
): string {
  return (
    getAdminPlanPath(
      plan,
      admin.catalog.products as
        Array<{ id?: string; code?: string }> | undefined,
      props.scope?.productId ?? null,
    ) ?? "/admin/bundles"
  );
}

function getDetailLink(row: unknown): string | null {
  const r = row as Record<string, any>;
  if (!r?.id) return null;
  if (props.section === "products") return `/admin/products/${r.id}`;
  if (props.section === "plans") return getPlanDetailLink(r);
  if (props.section === "aiModels") return `/admin/models/${r.id}`;
  if (props.section === "features" && r.productId) {
    return `/admin/products/${r.productId}/features/${r.id}`;
  }
  return null;
}

function onDeleteFromEditModal() {
  if (!selectedRow.value) return;
  openDeleteConfirm(selectedRow.value);
}

function openEditModal(row: unknown) {
  selectedRow.value = (row as Record<string, any>) ?? {};
  modalMode.value = "edit";
  isEntityModalOpen.value = true;
}

function openDeleteConfirm(row: unknown) {
  rowToDelete.value = (row as Record<string, any>) ?? null;
  isDeleteConfirmOpen.value = true;
}

async function confirmDelete() {
  if (!rowToDelete.value || !effectiveAction.value) return;

  const row = rowToDelete.value;
  let success = false;

  if (props.section === "productAiModels") {
    success = await admin.deleteEntity("productAiModel", undefined, {
      productId: row.productId,
      modelId: row.modelId,
    });
  } else {
    success = await admin.deleteEntity(effectiveAction.value, row.id);
  }

  if (success) {
    isDeleteConfirmOpen.value = false;
    isEntityModalOpen.value = false;
    rowToDelete.value = null;
  }
}
</script>

<template>
  <UCard :ui="{ body: 'p-0 overflow-x-auto' }">
    <template #header>
      <div class="flex flex-wrap items-center justify-between gap-4">
        <div class="flex items-center gap-2">
          <h2 class="font-semibold text-base">
            {{ sectionTitle }}
          </h2>
          <UBadge color="neutral" variant="subtle" size="sm">
            {{ effectiveRows.length }}
          </UBadge>
        </div>
        <div class="flex items-center gap-2">
          <USelect
            v-if="lifecycleAction"
            v-model="lifecycleFilter"
            :items="lifecycleOptions"
            :aria-label="t('admin.lifecycle.allStates')"
            size="xs"
          />
          <slot name="actions" />
          <UButton
            v-if="hasCreate"
            color="primary"
            size="xs"
            icon="i-lucide-plus"
            @click="openCreateModal"
          >
            {{
              section === "rates"
                ? t("admin.productDetail.createRateVersion")
                : t("common.create")
            }}
          </UButton>
        </div>
      </div>
    </template>

    <div class="overflow-x-auto">
      <table class="w-full text-left text-sm">
        <thead class="bg-muted/40 text-muted font-medium text-xs">
          <tr>
            <th v-if="sortableRow" class="w-px" scope="col">
              <span class="sr-only">{{ t("common.rowOrder") }}</span>
            </th>
            <th
              v-for="col in effectiveColumns"
              :key="col"
              :class="[
                'px-4 py-3 whitespace-nowrap',
                isNumericColumn(col) ? 'text-right' : '',
              ]"
            >
              {{ t(localeKeyFor(fieldLabels, col)) }}
            </th>
            <th
              v-if="hasRowActions"
              class="w-px px-4 py-3 text-right whitespace-nowrap"
            >
              <span class="sr-only">{{ t("common.actions") }}</span>
            </th>
          </tr>
        </thead>
        <tbody class="divide-y divide-default">
          <tr v-if="effectiveRows.length === 0">
            <td
              :colspan="
                effectiveColumns.length +
                (hasRowActions ? 1 : 0) +
                (sortableRow ? 1 : 0)
              "
              class="px-4 py-8 text-center text-muted text-sm"
            >
              {{ t("common.noData") }}
            </td>
          </tr>
          <component
            :is="sortableRow ? AdminSortableRow : 'tr'"
            v-for="(row, idx) in effectiveRows"
            v-else
            :key="sortableRow ? sortableRow(row).id : idx"
            v-bind="
              sortableRow
                ? {
                    itemId: sortableRow(row).id,
                    index: idx,
                    handleLabel: sortableRow(row).label,
                    disabled: sortingDisabled || effectiveRows.length < 2,
                  }
                : {}
            "
            class="hover:bg-muted/20 transition-colors"
          >
            <td
              v-for="col in effectiveColumns"
              :key="col"
              :class="[
                'max-w-xs break-words px-4 py-2.5 font-mono text-xs',
                isNumericColumn(col)
                  ? 'text-right tabular-nums whitespace-nowrap'
                  : '',
              ]"
            >
              <slot :name="`cell-${col}`" :row="row">
                <template v-if="col === 'isActive' || col === 'keepOnReadOnly'">
                  <UBadge
                    :color="(row as any)[col] ? 'success' : 'neutral'"
                    variant="subtle"
                    size="xs"
                  >
                    {{
                      col === "isActive"
                        ? formatEnum((row as any)[col] ? "active" : "inactive")
                        : formatEnum((row as any)[col] ? "true" : "false")
                    }}
                  </UBadge>
                </template>
                <template v-else-if="col === 'status'">
                  <UBadge
                    :color="
                      ['active', 'published', 'resolved', 'ok'].includes(
                        (row as any)[col],
                      )
                        ? 'success'
                        : ['revoked', 'error'].includes((row as any)[col])
                          ? 'error'
                          : ['open', 'partial'].includes((row as any)[col])
                            ? 'warning'
                            : 'neutral'
                    "
                    variant="subtle"
                    size="xs"
                  >
                    {{ formatEnum((row as any)[col]) }}
                  </UBadge>
                </template>
                <template v-else-if="section === 'plans' && col === 'kind'">
                  <UBadge
                    :color="
                      (row as any)[col] === 'bundle'
                        ? 'info'
                        : (row as any)[col] === 'addon'
                          ? 'warning'
                          : 'primary'
                    "
                    variant="subtle"
                    size="xs"
                    class="inline-flex items-center gap-1"
                  >
                    <UIcon
                      v-if="(row as any)[col] === 'bundle'"
                      name="i-lucide-boxes"
                      class="size-3"
                    />
                    <UIcon
                      v-else-if="(row as any)[col] === 'addon'"
                      name="i-lucide-puzzle"
                      class="size-3"
                    />
                    <UIcon v-else name="i-lucide-layers" class="size-3" />
                    <span>{{ formatEnum((row as any)[col]) }}</span>
                  </UBadge>
                </template>
                <template v-else-if="section === 'features' && col === 'key'">
                  <div class="inline-flex items-center gap-1">
                    <span class="font-medium font-mono text-xs">
                      {{ formatAdminCell(row, col) }}
                    </span>
                    <AppCopyValue
                      v-if="(row as any).key"
                      :value="String((row as any).key)"
                      icon-only
                    />
                  </div>
                </template>
                <template v-else-if="section === 'tasks' && col === 'id'">
                  <AppCopyValue
                    v-if="(row as any).id"
                    :value="String((row as any).id)"
                    :display="`${String((row as any).id).slice(0, 8)}...`"
                  />
                  <span v-else class="text-muted">—</span>
                </template>
                <template
                  v-else-if="
                    [
                      'pricing',
                      'kind',
                      'visibility',
                      'type',
                      'merge',
                      'window',
                    ].includes(col)
                  "
                >
                  <span class="font-sans">
                    {{ formatEnum((row as any)[col]) }}
                  </span>
                </template>
                <template
                  v-else-if="
                    ['productScope', 'events', 'scopes', 'enumValues'].includes(
                      col,
                    ) && Array.isArray((row as any)[col])
                  "
                >
                  <div
                    v-if="((row as any)[col] as unknown[]).length > 0"
                    class="flex flex-wrap gap-1"
                  >
                    <UBadge
                      v-for="(item, itemIdx) in (row as any)[col]"
                      :key="itemIdx"
                      color="neutral"
                      variant="subtle"
                      size="xs"
                    >
                      {{ String(item) }}
                    </UBadge>
                  </div>
                  <span v-else class="text-muted">—</span>
                </template>
                <template
                  v-else-if="
                    [
                      'effectiveFrom',
                      'effectiveTo',
                      'publishedAt',
                      'revokedAt',
                      'createdAt',
                      'resolvedAt',
                      'occurredAt',
                    ].includes(col)
                  "
                >
                  <AppDateTime
                    v-if="(row as any)[col]"
                    :value="String((row as any)[col])"
                  />
                  <span v-else class="text-muted">—</span>
                </template>
                <template v-else-if="col === 'accountId' && (row as any)[col]">
                  <div class="inline-flex items-center gap-1">
                    <NuxtLink
                      :to="`/admin/accounts/${(row as any)[col]}`"
                      class="inline-flex items-center gap-1 text-primary hover:underline font-mono text-xs"
                    >
                      <span
                        >{{ String((row as any)[col]).slice(0, 8) }}...</span
                      >
                      <UIcon
                        name="i-lucide-arrow-right"
                        class="size-3 text-muted shrink-0"
                      />
                    </NuxtLink>
                    <AppCopyValue
                      :value="String((row as any)[col])"
                      icon-only
                    />
                  </div>
                </template>
                <template
                  v-else-if="
                    col === 'name' &&
                    (section === 'products' ||
                      (section === 'plans' && (row as any).kind === 'bundle'))
                  "
                >
                  <div class="inline-flex items-center gap-1">
                    <span class="font-medium font-sans">
                      {{ formatAdminCell(row, col) }}
                    </span>
                    <AppCopyValue
                      v-if="(row as any).name"
                      :value="formatAdminCell(row, col)"
                      icon-only
                    />
                  </div>
                </template>
                <template
                  v-else-if="
                    (section === 'products' || section === 'plans') &&
                    col === 'code'
                  "
                >
                  <AppCopyValue
                    v-if="(row as any).code"
                    :value="String((row as any).code)"
                  />
                  <span v-else class="text-muted">—</span>
                </template>
                <template v-else-if="section === 'features' && col === 'price'">
                  <template
                    v-if="
                      (row as any).pricing === 'fixed' &&
                      getFeatureFixedPrice((row as any).id)
                    "
                  >
                    <div class="inline-flex items-center gap-1.5">
                      <span class="font-mono">
                        {{
                          formatFeatureFixedPrice(
                            getFeatureFixedPrice((row as any).id)!,
                          )
                        }}
                      </span>
                      <UBadge
                        v-if="
                          !getFeatureFixedPrice((row as any).id)!.publishedAt
                        "
                        color="warning"
                        variant="subtle"
                        size="xs"
                      >
                        v{{ getFeatureFixedPrice((row as any).id)!.version }}
                      </UBadge>
                    </div>
                  </template>
                  <span v-else class="text-muted">—</span>
                </template>
                <template v-else-if="section === 'plans' && col === 'name'">
                  <span class="font-medium font-sans">
                    {{ formatAdminCell(row, col) }}
                  </span>
                </template>
                <template v-else-if="section === 'plans' && col === 'versions'">
                  <div class="inline-flex items-center gap-1.5 font-sans">
                    <template
                      v-if="getPlanVersionsSummary((row as any).id).count > 0"
                    >
                      <UBadge
                        v-if="
                          getPlanVersionsSummary((row as any).id)
                            .latestVersion !== null
                        "
                        color="primary"
                        variant="subtle"
                        size="sm"
                      >
                        v{{
                          getPlanVersionsSummary((row as any).id).latestVersion
                        }}
                      </UBadge>
                    </template>
                    <UBadge v-else color="neutral" variant="subtle" size="sm">
                      {{ t("admin.plans.noVersions") }}
                    </UBadge>
                  </div>
                </template>
                <template v-else-if="section === 'aiModels' && col === 'model'">
                  <div class="inline-flex items-center gap-1">
                    <span class="font-medium font-sans">
                      {{ formatAdminCell(row, col) }}
                    </span>
                    <AppCopyValue
                      v-if="(row as any).provider && (row as any).model"
                      :value="`${(row as any).provider}/${(row as any).model}`"
                      icon-only
                    />
                  </div>
                </template>
                <template v-else-if="col === 'productId'">
                  <NuxtLink
                    v-if="findProduct((row as any)[col])"
                    :to="`/admin/products/${findProduct((row as any)[col])!.id}`"
                    class="inline-flex items-center gap-1 text-primary hover:underline font-sans font-medium"
                  >
                    <UIcon
                      name="i-lucide-package"
                      class="size-3.5 text-muted shrink-0"
                    />
                    <span>{{ findProduct((row as any)[col])!.name }}</span>
                    <span class="text-xs text-muted">
                      ({{ findProduct((row as any)[col])!.code }})
                    </span>
                  </NuxtLink>
                  <span v-else>{{ formatAdminCell(row, col) }}</span>
                </template>
                <template v-else-if="col === 'planId'">
                  <NuxtLink
                    v-if="findPlan((row as any)[col])"
                    :to="getPlanDetailLink(findPlan((row as any)[col]))"
                    class="inline-flex items-center gap-1 text-primary hover:underline font-sans font-medium"
                  >
                    <UIcon
                      name="i-lucide-layers"
                      class="size-3.5 text-muted shrink-0"
                    />
                    <span>{{ findPlan((row as any)[col])!.name }}</span>
                    <span class="text-xs text-muted">
                      ({{ findPlan((row as any)[col])!.code }})
                    </span>
                  </NuxtLink>
                  <span v-else>{{ formatAdminCell(row, col) }}</span>
                </template>
                <template
                  v-else-if="section === 'limitPolicies' && col === 'meter'"
                >
                  <span class="font-sans">
                    {{
                      t(
                        localeKeyFor(
                          limitMeters,
                          String((row as any)[col] ?? ""),
                        ),
                      )
                    }}
                  </span>
                </template>
                <template
                  v-else-if="section === 'limitPolicies' && col === 'max'"
                >
                  <template v-if="hasNumericValue((row as any)[col])">
                    <UTooltip
                      v-if="(row as any).meter === 'credits'"
                      :text="
                        t('admin.units.milliCreditsRaw', {
                          value: formatRawUnits((row as any)[col], locale),
                        })
                      "
                    >
                      <span class="cursor-help">
                        {{ formatCredits(String((row as any)[col]), locale) }}
                      </span>
                    </UTooltip>
                    <UTooltip
                      v-else-if="(row as any).meter === 'cost_nanos'"
                      :text="
                        t('admin.units.nanoUsdRaw', {
                          value: formatRawUnits((row as any)[col], locale),
                        })
                      "
                    >
                      <span class="cursor-help">
                        {{ formatUsdFromNanos((row as any)[col], locale) }}
                      </span>
                    </UTooltip>
                    <span v-else>
                      {{ formatRawUnits((row as any)[col], locale) }}
                    </span>
                  </template>
                  <span v-else class="text-muted">—</span>
                </template>
                <template v-else-if="col === 'creditsMilli'">
                  <span v-if="hasNumericValue((row as any)[col])">
                    {{ formatCredits(String((row as any)[col]), locale) }}
                  </span>
                  <span v-else class="text-muted">—</span>
                </template>
                <template v-else-if="isCreditMilliColumn(col)">
                  <UTooltip
                    v-if="hasNumericValue((row as any)[col])"
                    :text="
                      t('admin.units.milliCreditsRaw', {
                        value: formatRawUnits((row as any)[col], locale),
                      })
                    "
                  >
                    <span class="cursor-help">
                      {{ formatCredits(String((row as any)[col]), locale) }}
                    </span>
                  </UTooltip>
                  <span v-else class="text-muted">—</span>
                </template>
                <template v-else-if="col === 'creditValueMicros'">
                  <span v-if="hasNumericValue((row as any)[col])">
                    {{
                      new Intl.NumberFormat(locale, {
                        maximumFractionDigits: 6,
                      }).format(Number((row as any)[col]) / 1_000_000)
                    }}
                  </span>
                  <span v-else class="text-muted">—</span>
                </template>
                <template v-else-if="isUsdNanosColumn(col)">
                  <UTooltip
                    v-if="hasNumericValue((row as any)[col])"
                    :text="
                      t('admin.units.nanoUsdRaw', {
                        value: formatRawUnits((row as any)[col], locale),
                      })
                    "
                  >
                    <span
                      class="cursor-help"
                      :class="getMarginColorClass(col, (row as any)[col])"
                    >
                      {{ formatUsdFromNanos((row as any)[col], locale) }}
                    </span>
                  </UTooltip>
                  <span v-else class="text-muted">—</span>
                </template>
                <template v-else-if="col === 'modelId'">
                  <NuxtLink
                    v-if="findAiModel((row as any)[col])"
                    :to="`/admin/models/${findAiModel((row as any)[col])!.id}`"
                    class="inline-flex items-center gap-1 text-primary hover:underline font-sans font-medium"
                  >
                    <UIcon
                      name="i-lucide-cpu"
                      class="size-3.5 text-muted shrink-0"
                    />
                    <span>
                      {{ findAiModel((row as any)[col])!.provider }}/{{
                        findAiModel((row as any)[col])!.model
                      }}
                    </span>
                  </NuxtLink>
                  <span v-else>{{ formatAdminCell(row, col) }}</span>
                </template>
                <template
                  v-else-if="COPYABLE_COLUMNS.has(col) && (row as any)[col]"
                >
                  <AppCopyValue :value="String((row as any)[col])" />
                </template>
                <template v-else>
                  {{ formatAdminCell(row, col) }}
                </template>
              </slot>
            </td>

            <!-- Row actions -->
            <td
              v-if="hasRowActions"
              class="px-4 py-2 text-right whitespace-nowrap"
              @click.stop
            >
              <div class="flex items-center justify-end gap-1">
                <slot name="row-actions" :row="row" />

                <template v-if="canWriteSection">
                  <!-- Publish draft version / rate / markup -->
                  <UButton
                    v-if="publishTarget && !(row as any).publishedAt"
                    color="success"
                    variant="soft"
                    size="xs"
                    icon="i-lucide-rocket"
                    :title="t('admin.lifecycle.publish')"
                    @click="openPublishModal(row)"
                  >
                    {{ t("admin.lifecycle.publish") }}
                  </UButton>

                  <!-- End version sales -->
                  <UButton
                    v-if="
                      section === 'versions' &&
                      (row as any).publishedAt &&
                      !(row as any).revokedAt
                    "
                    color="neutral"
                    variant="ghost"
                    size="xs"
                    icon="i-lucide-calendar-off"
                    :title="t('admin.lifecycle.endVersion')"
                    @click="openEndVersionModal(row)"
                  />

                  <!-- Revoke plan version -->
                  <UButton
                    v-if="section === 'versions' && !(row as any).revokedAt"
                    color="warning"
                    variant="ghost"
                    size="xs"
                    icon="i-lucide-ban"
                    :title="t('admin.lifecycle.revokeVersion')"
                    @click="openRevokeVersionConfirm(row)"
                  />

                  <!-- Revoke API key -->
                  <UButton
                    v-if="
                      section === 'keys' && (row as any).status !== 'revoked'
                    "
                    color="warning"
                    variant="soft"
                    size="xs"
                    icon="i-lucide-shield-off"
                    :title="t('admin.lifecycle.revokeKey')"
                    @click="openRevokeKeyConfirm(row)"
                  >
                    {{ t("admin.lifecycle.revokeKey") }}
                  </UButton>

                  <!-- Webhook endpoint actions -->
                  <UButton
                    v-if="section === 'webhookEndpoints'"
                    color="neutral"
                    variant="soft"
                    size="xs"
                    icon="i-lucide-send"
                    :title="t('admin.lifecycle.sendTestWebhook')"
                    :disabled="
                      (row as Record<string, any>)?.status !== 'active'
                    "
                    :loading="admin.busy"
                    @click="triggerTestWebhook(row)"
                  >
                    {{ t("admin.lifecycle.sendTestWebhook") }}
                  </UButton>
                  <UButton
                    v-if="section === 'webhookEndpoints'"
                    color="warning"
                    variant="ghost"
                    size="xs"
                    icon="i-lucide-refresh-cw"
                    :title="t('admin.lifecycle.rotateWebhookSecret')"
                    @click="openRotateWebhookConfirm(row)"
                  />

                  <!-- Resolve / Dismiss AdminTask -->
                  <UButton
                    v-if="section === 'tasks' && (row as any).status === 'open'"
                    color="success"
                    variant="soft"
                    size="xs"
                    icon="i-lucide-check"
                    :loading="admin.busy"
                    @click="reviewTask(row)"
                  >
                    {{
                      (row as any).kind === "account_provider_erasure"
                        ? t("admin.lifecycle.confirmProviderErasure")
                        : t("admin.lifecycle.resolveTask")
                    }}
                  </UButton>
                  <UButton
                    v-if="
                      section === 'tasks' &&
                      (row as any).status === 'open' &&
                      (row as any).kind !== 'account_provider_erasure'
                    "
                    color="neutral"
                    variant="ghost"
                    size="xs"
                    icon="i-lucide-x"
                    :title="t('admin.lifecycle.dismissTask')"
                    :loading="admin.busy"
                    @click="resolveTask(row, 'dismissed')"
                  />
                </template>

                <UButton
                  v-if="canWriteSection && lifecycleAction"
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  :disabled="admin.busy"
                  @click="changeLifecycle(row)"
                >
                  {{ lifecycleLabel(row) }}
                </UButton>
                <UButton
                  v-if="canEditRow(row)"
                  color="neutral"
                  variant="ghost"
                  size="xs"
                  icon="i-lucide-pencil"
                  :title="t('common.edit')"
                  @click="openEditModal(row)"
                />

                <UButton
                  v-if="getDetailLink(row)"
                  :to="getDetailLink(row)!"
                  color="neutral"
                  variant="ghost"
                  size="xs"
                  icon="i-lucide-arrow-right"
                  :title="t('common.moreInfo')"
                />
              </div>
            </td>
          </component>
        </tbody>
      </table>
    </div>
  </UCard>

  <AppConfirmModal
    v-model:open="isProviderTaskConfirmOpen"
    :title="t('admin.lifecycle.confirmProviderErasure')"
    :description="t('admin.lifecycle.confirmProviderErasureDescription')"
    :confirm-text="t('admin.lifecycle.resolveTask')"
    :loading="admin.busy"
    @confirm="resolveTask(providerTask)"
  />

  <!-- Create / Edit Entity Modal -->
  <AdminEntityModal
    v-if="effectiveAction"
    v-model:open="isEntityModalOpen"
    :action="effectiveAction"
    :mode="modalMode"
    :initial-data="selectedRow"
    :locked-fields="lockedFields"
    :scope="scope"
    :can-delete="hasDelete && !isImmutablePublishedRow(selectedRow)"
    @delete="onDeleteFromEditModal"
  />

  <!-- Delete Confirmation Modal -->
  <AppConfirmModal
    v-model:open="isDeleteConfirmOpen"
    :title="t('admin.deleteConfirmTitle')"
    :description="t('admin.deleteConfirmDesc')"
    color="error"
    icon="i-lucide-triangle-alert"
    :confirm-text="t('common.delete')"
    :loading="admin.busy"
    @confirm="confirmDelete"
  />

  <!-- Publish Modal -->
  <AppModal
    v-model:open="isPublishModalOpen"
    :title="t('admin.lifecycle.publishTitle')"
  >
    <form class="space-y-4" @submit.prevent="confirmPublish">
      <p class="text-sm text-muted">
        {{ t("admin.lifecycle.publishDesc") }}
      </p>
      <UAlert
        v-if="lifecycleError"
        color="error"
        variant="subtle"
        :title="lifecycleError"
        icon="i-lucide-alert-circle"
      />
      <UFormField :label="t('admin.fields.effectiveFrom')">
        <AppDateTimeInput v-model="publishEffectiveFrom" required />
      </UFormField>
      <div class="flex justify-end gap-2 pt-2">
        <UButton
          color="neutral"
          variant="ghost"
          @click="isPublishModalOpen = false"
        >
          {{ t("common.cancel") }}
        </UButton>
        <UButton type="submit" color="success" :loading="admin.busy">
          {{ t("admin.lifecycle.publish") }}
        </UButton>
      </div>
    </form>
  </AppModal>

  <!-- End Version Sales Modal -->
  <AppModal
    v-model:open="isEndVersionModalOpen"
    :title="t('admin.lifecycle.endVersionTitle')"
  >
    <form class="space-y-4" @submit.prevent="confirmEndVersion">
      <p class="text-sm text-muted">
        {{ t("admin.lifecycle.endVersionDesc") }}
      </p>
      <UAlert
        v-if="lifecycleError"
        color="error"
        variant="subtle"
        :title="lifecycleError"
        icon="i-lucide-alert-circle"
      />
      <UFormField :label="t('admin.fields.effectiveTo')">
        <AppDateTimeInput v-model="endVersionEffectiveTo" required />
      </UFormField>
      <div class="flex justify-end gap-2 pt-2">
        <UButton
          color="neutral"
          variant="ghost"
          @click="isEndVersionModalOpen = false"
        >
          {{ t("common.cancel") }}
        </UButton>
        <UButton type="submit" color="primary" :loading="admin.busy">
          {{ t("common.save") }}
        </UButton>
      </div>
    </form>
  </AppModal>

  <!-- Revoke API Key Confirmation -->
  <AppConfirmModal
    v-model:open="isRevokeKeyConfirmOpen"
    :title="t('admin.lifecycle.revokeKeyTitle')"
    :description="t('admin.lifecycle.revokeKeyDesc')"
    color="warning"
    icon="i-lucide-shield-off"
    :confirm-text="t('admin.lifecycle.revokeKey')"
    :loading="admin.busy"
    @confirm="confirmRevokeKey"
  />

  <!-- Rotate Webhook Secret Confirmation -->
  <AppConfirmModal
    v-model:open="isRotateWebhookConfirmOpen"
    :title="t('admin.lifecycle.rotateWebhookSecretTitle')"
    :description="t('admin.lifecycle.rotateWebhookSecretDesc')"
    color="warning"
    icon="i-lucide-refresh-cw"
    :confirm-text="t('admin.lifecycle.rotateWebhookSecret')"
    :loading="admin.busy"
    @confirm="confirmRotateWebhook"
  />

  <UAlert
    v-if="section === 'webhookEndpoints' && webhookFeedback"
    :color="webhookFeedback.color"
    variant="subtle"
    class="mt-3"
    :title="webhookFeedback.title"
    :description="webhookFeedback.description"
    :icon="
      webhookFeedback.color === 'success'
        ? 'i-lucide-check-circle'
        : 'i-lucide-alert-circle'
    "
    close
    @update:open="webhookFeedback = null"
  />

  <!-- Revoke Plan Version Confirmation -->
  <AppConfirmModal
    v-model:open="isRevokeVersionConfirmOpen"
    :title="t('admin.lifecycle.revokeVersionTitle')"
    :description="t('admin.lifecycle.revokeVersionDesc')"
    color="warning"
    icon="i-lucide-ban"
    :confirm-text="t('admin.lifecycle.revokeVersion')"
    :loading="admin.busy"
    @confirm="confirmRevokeVersion"
  />
</template>
