<script setup lang="ts">
definePageMeta({ layout: "admin" });

type PlanVersionStatus =
  "active" | "scheduled" | "draft" | "revoked" | "archived";

const { t, te } = useI18n();
const route = useRoute();
const router = useRouter();
const admin = useAdminStore();

const planId = computed(() => String(route.params.id || ""));

const plan = computed(() => {
  const list = admin.catalog.plans as Array<Record<string, any>> | undefined;
  return (
    list?.find((p) => p.id === planId.value || p.code === planId.value) ?? null
  );
});

const planSwitchItems = computed(() => {
  const list = admin.catalog.plans as Array<Record<string, any>> | undefined;
  return (list ?? []).map((p) => ({
    label: `${p.name} (${p.code})`,
    value: String(p.id),
  }));
});

function onSelectPlan(newId: string) {
  if (newId && newId !== plan.value?.id) {
    void router.push(`/admin/plans/${newId}`);
  }
}

useHead({
  title: () =>
    plan.value
      ? `${plan.value.name} (${plan.value.code})`
      : t("admin.planDetail.notFound"),
});

const planVersions = computed(() => {
  if (!plan.value?.id) return [];
  const list = (admin.catalog.versions ?? []) as Array<Record<string, any>>;
  return list
    .filter((v) => v.planId === plan.value?.id)
    .sort((a, b) => Number(b.version) - Number(a.version));
});

const activeVersion = computed(() => {
  const now = Date.now();
  const candidates = planVersions.value.filter((v) => {
    if (!v.publishedAt || v.revokedAt) return false;
    const from = v.effectiveFrom ? new Date(v.effectiveFrom).getTime() : 0;
    const to = v.effectiveTo ? new Date(v.effectiveTo).getTime() : Infinity;
    return from <= now && to > now;
  });
  if (!candidates.length) return null;
  return candidates.sort((a, b) => {
    const diff =
      new Date(b.effectiveFrom).getTime() - new Date(a.effectiveFrom).getTime();
    if (diff !== 0) return diff;
    return Number(b.version) - Number(a.version);
  })[0];
});

const hasPublishedVersions = computed(() =>
  planVersions.value.some((v) => Boolean(v.publishedAt)),
);

const nextPlanVersion = computed(() => {
  if (!planVersions.value.length) return 1;
  const max = Math.max(
    ...planVersions.value.map((v) => Number(v.version) || 1),
  );
  return max + 1;
});

function getVersionStatus(v: Record<string, any>): PlanVersionStatus {
  if (v.revokedAt) return "revoked";
  if (!v.publishedAt) return "draft";
  if (activeVersion.value?.id === v.id) return "active";
  const now = Date.now();
  const from = v.effectiveFrom ? new Date(v.effectiveFrom).getTime() : 0;
  if (from > now) return "scheduled";
  return "archived";
}

function getStatusBadgeColor(
  status: PlanVersionStatus,
): "success" | "info" | "neutral" | "warning" | "error" {
  switch (status) {
    case "active":
      return "success";
    case "scheduled":
      return "info";
    case "draft":
      return "warning";
    case "revoked":
      return "error";
    case "archived":
    default:
      return "neutral";
  }
}

function formatCreditGrants(
  grants: unknown,
): Array<{ product: string; credits: string }> {
  if (!grants || typeof grants !== "object") return [];
  return Object.entries(grants as Record<string, unknown>).map(
    ([product, raw]) => {
      const num = Number(raw);
      const credits = Number.isFinite(num)
        ? (num / 1000).toLocaleString(undefined, { maximumFractionDigits: 3 })
        : String(raw);
      return { product, credits };
    },
  );
}

function formatEntitlements(
  entitlements: unknown,
): Array<{ product: string; key: string; value: string }> {
  if (!entitlements || typeof entitlements !== "object") return [];
  const result: Array<{ product: string; key: string; value: string }> = [];
  for (const [product, map] of Object.entries(
    entitlements as Record<string, unknown>,
  )) {
    if (map && typeof map === "object") {
      for (const [key, val] of Object.entries(map as Record<string, unknown>)) {
        result.push({ product, key, value: String(val) });
      }
    }
  }
  return result;
}

function formatLimitsCount(limits: unknown): number {
  if (!limits || typeof limits !== "object") return 0;
  let total = 0;
  for (const rules of Object.values(limits as Record<string, unknown>)) {
    if (Array.isArray(rules)) total += rules.length;
  }
  return total;
}

function formatInterval(interval?: string, count?: number): string {
  if (!interval) return "—";
  const key = `admin.enums.grantInterval.${interval}`;
  const label = te(key) ? t(key) : interval;
  const n = Number(count) || 1;
  return n > 1 ? `${n} × ${label}` : label;
}

function getPlanKindColor(kind?: string): "primary" | "info" | "warning" {
  if (kind === "bundle") return "info";
  if (kind === "addon") return "warning";
  return "primary";
}

function formatPlanKind(kind?: string): string {
  if (!kind) return "—";
  const key = `admin.enums.${kind}`;
  return te(key) ? t(key) : kind;
}

function findProductByCode(code: string): Record<string, any> | null {
  const list = admin.catalog.products as Array<Record<string, any>> | undefined;
  return list?.find((p) => p.code === code) ?? null;
}

const isEditModalOpen = ref(false);
const isDeleteConfirmOpen = ref(false);
const isDeleting = ref(false);
const isHistoryExpanded = ref(false);
const isVersionModalOpen = ref(false);
const versionInitialData = ref<Record<string, any> | null>(null);
const isPublishingId = ref<string | null>(null);

function openCreateVersionModal() {
  if (!plan.value?.id) return;
  versionInitialData.value = null;
  isVersionModalOpen.value = true;
}

function openCloneVersionModal(pv: Record<string, any>) {
  if (!plan.value?.id) return;
  versionInitialData.value = {
    creditGrants: pv.creditGrants ?? {},
    limits: pv.limits ?? {},
    entitlements: pv.entitlements ?? {},
    creditGrantInterval: pv.creditGrantInterval ?? "month",
    creditGrantIntervalCount: pv.creditGrantIntervalCount ?? 1,
  };
  isVersionModalOpen.value = true;
}

async function onPublishVersion(versionId: string) {
  isPublishingId.value = versionId;
  try {
    await admin.executeAction("publish", ["target", "id", "effectiveFrom"], {
      target: "version",
      id: versionId,
      effectiveFrom: new Date().toISOString(),
    });
  } finally {
    isPublishingId.value = null;
  }
}

async function onDeleteVersion(versionId: string) {
  await admin.deleteEntity("version", versionId);
}

async function confirmDelete() {
  if (!plan.value?.id) return;
  isDeleting.value = true;
  try {
    const ok = await admin.deleteEntity("plan", plan.value.id);
    if (ok) {
      isDeleteConfirmOpen.value = false;
      await router.push("/admin/plans");
    }
  } finally {
    isDeleting.value = false;
  }
}
</script>

<template>
  <div class="space-y-6">
    <!-- Breadcrumbs -->
    <AppBreadcrumb
      back-to="/admin/plans"
      :back-label="t('admin.planDetail.backToPlans')"
      :current-label="plan?.name ?? planId"
      :current-value="plan?.id ?? planId"
      :switch-items="planSwitchItems"
      :switch-aria-label="t('admin.planDetail.switchPlan')"
      @select="onSelectPlan"
    />

    <!-- Plan not found -->
    <div v-if="!plan" class="py-12">
      <AppEmptyState
        :title="t('admin.planDetail.notFound')"
        :description="t('admin.planDetail.notFoundDesc')"
        icon="i-lucide-layers"
      >
        <template #actions>
          <UButton to="/admin/plans" color="primary" icon="i-lucide-arrow-left">
            {{ t("admin.planDetail.backToPlans") }}
          </UButton>
        </template>
      </AppEmptyState>
    </div>

    <!-- Plan Content -->
    <div v-else class="space-y-6">
      <UCard>
        <div
          class="flex flex-col sm:flex-row sm:items-center justify-between gap-4"
        >
          <div class="flex items-center gap-3">
            <div class="p-2 rounded-lg bg-primary/10 text-primary">
              <UIcon name="i-lucide-layers" class="size-6" />
            </div>
            <div>
              <div class="flex items-center gap-2">
                <h1 class="text-xl font-bold tracking-tight">
                  {{ plan.name }}
                </h1>
                <UBadge color="neutral" variant="outline" size="sm">
                  {{ plan.code }}
                </UBadge>
                <UBadge
                  :color="getPlanKindColor(plan.kind)"
                  variant="subtle"
                  size="sm"
                  class="inline-flex items-center gap-1"
                >
                  <UIcon
                    v-if="plan.kind === 'bundle'"
                    name="i-lucide-boxes"
                    class="size-3.5"
                  />
                  <span>{{ formatPlanKind(plan.kind) }}</span>
                </UBadge>
              </div>
              <div class="flex items-center gap-3 text-xs text-muted pt-1">
                <div class="flex items-center gap-1 font-mono">
                  <span>ID:</span>
                  <AppCopyValue :value="plan.id" />
                </div>
              </div>
            </div>
          </div>

          <div class="flex items-center gap-2">
            <UButton
              color="neutral"
              variant="soft"
              size="sm"
              icon="i-lucide-pencil"
              @click="isEditModalOpen = true"
            >
              {{ t("common.edit") }}
            </UButton>
            <UButton
              color="error"
              variant="soft"
              size="sm"
              icon="i-lucide-trash-2"
              @click="isDeleteConfirmOpen = true"
            >
              {{ t("common.delete") }}
            </UButton>
          </div>
        </div>

        <USeparator class="my-4" />

        <!-- Covered Products (productScope) -->
        <div class="space-y-2">
          <span class="text-xs font-medium text-muted uppercase tracking-wider">
            {{
              Array.isArray(plan.productScope) && plan.productScope.length === 1
                ? t("admin.planDetail.product")
                : t("admin.planDetail.productScope")
            }}:
          </span>
          <div class="flex flex-wrap items-center gap-2">
            <template
              v-if="
                Array.isArray(plan.productScope) && plan.productScope.length > 0
              "
            >
              <template v-for="scopeCode in plan.productScope" :key="scopeCode">
                <NuxtLink
                  v-if="findProductByCode(scopeCode)"
                  :to="`/admin/products/${findProductByCode(scopeCode)!.id}`"
                  class="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-muted/40 hover:bg-muted text-xs font-medium transition-colors"
                >
                  <UIcon name="i-lucide-package" class="size-3 text-primary" />
                  <span>{{ findProductByCode(scopeCode)!.name }}</span>
                  <span class="text-muted">({{ scopeCode }})</span>
                  <UIcon
                    name="i-lucide-arrow-right"
                    class="size-2.5 text-muted ml-0.5"
                  />
                </NuxtLink>
                <UBadge v-else color="neutral" variant="subtle" size="sm">
                  {{ scopeCode }}
                </UBadge>
              </template>
            </template>
            <span v-else class="text-xs text-muted">
              {{ t("common.noData") }}
            </span>
          </div>
        </div>

        <UAlert
          v-if="plan.kind === 'bundle'"
          color="info"
          variant="subtle"
          icon="i-lucide-boxes"
          :description="
            t('admin.planDetail.bundleHint', {
              count: Array.isArray(plan.productScope)
                ? plan.productScope.length
                : 0,
            })
          "
          class="mt-4"
        />
      </UCard>

      <!-- Section: Active Plan Version -->
      <UCard>
        <template #header>
          <div class="flex items-center justify-between gap-4">
            <div class="min-w-0">
              <div class="flex flex-wrap items-center gap-2">
                <h2 class="font-semibold text-base">
                  {{ t("admin.planDetail.activeVersion") }}
                </h2>
                <UBadge
                  v-if="activeVersion"
                  color="success"
                  variant="subtle"
                  size="sm"
                >
                  v{{ activeVersion.version }}
                </UBadge>
                <UBadge
                  v-if="activeVersion?.creditGrantInterval"
                  color="neutral"
                  variant="outline"
                  size="xs"
                >
                  {{
                    formatInterval(
                      activeVersion.creditGrantInterval,
                      activeVersion.creditGrantIntervalCount,
                    )
                  }}
                </UBadge>
              </div>
              <p v-if="activeVersion" class="text-xs text-muted mt-0.5">
                {{ t("admin.planDetail.effectiveFrom") }}:
                <AppDateTime :value="String(activeVersion.effectiveFrom)" />
              </p>
              <p v-else class="text-xs text-muted mt-0.5">
                {{ t("admin.planDetail.noActiveVersion") }}
              </p>
            </div>
            <UButton
              color="primary"
              size="xs"
              icon="i-lucide-plus"
              class="whitespace-nowrap shrink-0"
              @click="openCreateVersionModal"
            >
              {{ t("admin.planDetail.addVersion") }}
            </UButton>
          </div>
        </template>

        <div v-if="activeVersion" class="grid grid-cols-1 md:grid-cols-3 gap-3">
          <!-- Credit Grants -->
          <div
            class="rounded-lg border border-default bg-muted/15 px-3 py-2.5 space-y-1.5"
          >
            <div class="text-xs font-medium text-muted">
              {{ t("admin.planDetail.creditsSummary") }}
            </div>
            <div
              v-if="formatCreditGrants(activeVersion.creditGrants).length > 0"
              class="flex flex-wrap gap-1.5"
            >
              <UBadge
                v-for="item in formatCreditGrants(activeVersion.creditGrants)"
                :key="item.product"
                color="primary"
                variant="subtle"
                size="sm"
                class="font-mono"
              >
                {{ item.product }}: {{ item.credits }}
              </UBadge>
            </div>
            <div v-else class="text-xs text-muted">
              {{ t("common.noData") }}
            </div>
          </div>

          <!-- Entitlements -->
          <div
            class="rounded-lg border border-default bg-muted/15 px-3 py-2.5 space-y-1.5"
          >
            <div class="text-xs font-medium text-muted">
              {{ t("admin.planDetail.entitlementsSummary") }}
            </div>
            <div
              v-if="formatEntitlements(activeVersion.entitlements).length > 0"
              class="flex flex-wrap gap-1.5"
            >
              <UBadge
                v-for="(item, idx) in formatEntitlements(
                  activeVersion.entitlements,
                )"
                :key="idx"
                color="neutral"
                variant="subtle"
                size="xs"
                class="font-mono"
              >
                {{ item.product }}.{{ item.key }}={{ item.value }}
              </UBadge>
            </div>
            <div v-else class="text-xs text-muted">
              {{ t("common.noData") }}
            </div>
          </div>

          <!-- Limits -->
          <div
            class="rounded-lg border border-default bg-muted/15 px-3 py-2.5 space-y-1.5"
          >
            <div class="text-xs font-medium text-muted">
              {{ t("admin.planDetail.limitsSummary") }}
            </div>
            <div class="text-sm font-medium">
              {{
                formatLimitsCount(activeVersion.limits) > 0
                  ? t("admin.planDetail.limitsCount", {
                      count: formatLimitsCount(activeVersion.limits),
                    })
                  : t("common.noData")
              }}
            </div>
          </div>
        </div>
        <div v-else class="text-sm text-muted py-2">
          {{ t("admin.planDetail.noActiveVersionHint") }}
        </div>
      </UCard>

      <!-- Section: Version History (collapsed by default) -->
      <UCard :ui="{ body: isHistoryExpanded ? 'p-0' : 'hidden' }">
        <template #header>
          <button
            type="button"
            class="w-full flex items-center justify-between gap-4 text-left cursor-pointer"
            @click="isHistoryExpanded = !isHistoryExpanded"
          >
            <div class="min-w-0">
              <div class="flex items-center gap-2">
                <h2 class="font-semibold text-base">
                  {{ t("admin.planDetail.versionHistory") }}
                </h2>
                <UBadge color="neutral" variant="subtle" size="xs">
                  {{ planVersions.length }}
                </UBadge>
              </div>
              <p class="text-xs text-muted">
                {{ t("admin.planDetail.versionHistoryDesc") }}
              </p>
            </div>
            <UIcon
              :name="
                isHistoryExpanded
                  ? 'i-lucide-chevron-up'
                  : 'i-lucide-chevron-down'
              "
              class="size-5 text-muted shrink-0"
            />
          </button>
        </template>

        <div class="overflow-x-auto">
          <table class="w-full text-left text-sm">
            <thead class="bg-muted/40 text-muted font-medium text-xs">
              <tr>
                <th class="px-4 py-3 whitespace-nowrap">
                  {{ t("admin.fields.version") }}
                </th>
                <th class="px-4 py-3 whitespace-nowrap">
                  {{ t("admin.fields.effectiveFrom") }}
                </th>
                <th class="px-4 py-3 whitespace-nowrap">
                  {{ t("admin.fields.creditGrantInterval") }}
                </th>
                <th class="px-4 py-3 whitespace-nowrap">
                  {{ t("admin.planDetail.creditsSummary") }}
                </th>
                <th class="px-4 py-3 whitespace-nowrap">
                  {{ t("admin.planDetail.entitlementsSummary") }}
                </th>
                <th class="px-4 py-3 whitespace-nowrap">
                  {{ t("admin.fields.status") }}
                </th>
                <th class="px-4 py-3 text-right whitespace-nowrap">
                  {{ t("admin.actionsColumn") }}
                </th>
              </tr>
            </thead>
            <tbody class="divide-y divide-default">
              <tr v-if="planVersions.length === 0">
                <td
                  colspan="7"
                  class="px-4 py-8 text-center text-muted text-sm"
                >
                  {{ t("admin.planDetail.noVersions") }}
                </td>
              </tr>
              <tr
                v-for="pv in planVersions"
                :key="pv.id"
                class="hover:bg-muted/20 transition-colors"
              >
                <td
                  class="px-4 py-3 font-mono font-bold text-xs whitespace-nowrap"
                >
                  v{{ pv.version }}
                </td>
                <td class="px-4 py-3 text-xs whitespace-nowrap">
                  <AppDateTime
                    v-if="pv.effectiveFrom"
                    :value="String(pv.effectiveFrom)"
                  />
                  <span v-else class="text-muted">—</span>
                </td>
                <td class="px-4 py-3 text-xs text-muted whitespace-nowrap">
                  {{
                    formatInterval(
                      pv.creditGrantInterval,
                      pv.creditGrantIntervalCount,
                    )
                  }}
                </td>
                <td class="px-4 py-3">
                  <div
                    v-if="formatCreditGrants(pv.creditGrants).length > 0"
                    class="flex flex-wrap gap-1"
                  >
                    <UBadge
                      v-for="item in formatCreditGrants(pv.creditGrants)"
                      :key="item.product"
                      color="primary"
                      variant="subtle"
                      size="xs"
                      class="font-mono"
                    >
                      {{ item.product }}: {{ item.credits }}
                    </UBadge>
                  </div>
                  <span v-else class="text-xs text-muted">—</span>
                </td>
                <td class="px-4 py-3">
                  <div
                    v-if="formatEntitlements(pv.entitlements).length > 0"
                    class="flex flex-wrap gap-1"
                  >
                    <UBadge
                      v-for="(item, idx) in formatEntitlements(pv.entitlements)"
                      :key="idx"
                      color="neutral"
                      variant="subtle"
                      size="xs"
                      class="font-mono"
                    >
                      {{ item.key }}={{ item.value }}
                    </UBadge>
                  </div>
                  <span v-else class="text-xs text-muted">—</span>
                </td>
                <td class="px-4 py-3 whitespace-nowrap">
                  <UBadge
                    :color="getStatusBadgeColor(getVersionStatus(pv))"
                    variant="subtle"
                    size="xs"
                  >
                    {{
                      t(
                        `admin.planDetail.versionStatus.${getVersionStatus(pv)}`,
                      )
                    }}
                  </UBadge>
                </td>
                <td class="px-4 py-3 text-right whitespace-nowrap">
                  <div class="flex items-center justify-end gap-1.5">
                    <UButton
                      v-if="!pv.publishedAt"
                      color="primary"
                      variant="subtle"
                      size="xs"
                      icon="i-lucide-check-circle"
                      :loading="isPublishingId === pv.id"
                      @click="onPublishVersion(pv.id)"
                    >
                      {{ t("admin.routes.publishNow") }}
                    </UButton>
                    <UButton
                      v-if="!pv.publishedAt"
                      color="error"
                      variant="ghost"
                      size="xs"
                      icon="i-lucide-trash-2"
                      @click="onDeleteVersion(pv.id)"
                    />
                    <UButton
                      v-if="pv.publishedAt"
                      color="neutral"
                      variant="ghost"
                      size="xs"
                      icon="i-lucide-copy-plus"
                      :title="t('admin.routes.cloneVersion')"
                      @click="openCloneVersionModal(pv)"
                    />
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </UCard>

      <!-- Create Plan Version Modal (visual editor, version auto-incremented) -->
      <AdminPlanVersionModal
        v-model:open="isVersionModalOpen"
        :plan-id="plan.id"
        :product-scope="
          Array.isArray(plan.productScope) ? plan.productScope : []
        "
        :next-version="nextPlanVersion"
        :initial-data="versionInitialData"
        @success="admin.load()"
      />

      <!-- Edit Plan Modal -->
      <AdminEntityModal
        v-model:open="isEditModalOpen"
        action="plan"
        mode="edit"
        :initial-data="plan"
        :disabled-fields="hasPublishedVersions ? ['kind', 'productScope'] : []"
        :disabled-field-hint="
          hasPublishedVersions
            ? t('admin.planDetail.publishedFieldsLocked')
            : undefined
        "
      />

      <!-- Delete Confirmation Modal -->
      <AppConfirmModal
        v-model:open="isDeleteConfirmOpen"
        :title="t('admin.planDetail.deleteTitle')"
        :description="t('admin.planDetail.deleteConfirm', { name: plan.name })"
        :confirm-label="t('common.delete')"
        confirm-color="error"
        :loading="isDeleting"
        @confirm="confirmDelete"
      />
    </div>
  </div>
</template>
