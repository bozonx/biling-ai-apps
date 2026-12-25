<script setup lang="ts">
definePageMeta({ layout: "admin" });

const { t, te } = useI18n();
const route = useRoute();
const router = useRouter();
const admin = useAdminStore();

const productId = computed(() => String(route.params.id || ""));

const product = computed(() => {
  const list = admin.catalog.products as Array<Record<string, any>> | undefined;
  return (
    list?.find((p) => p.id === productId.value || p.code === productId.value) ??
    null
  );
});

useHead({
  title: () =>
    product.value
      ? `${product.value.name} (${product.value.code})`
      : t("admin.productDetail.notFound"),
});

function formatEnum(value: unknown): string {
  const str = String(value ?? "");
  if (!str) return "";
  const key = `admin.enums.${str}`;
  return te(key) ? t(key) : str;
}

function formatDuration(secondsRaw: unknown): string {
  const seconds = Number(secondsRaw ?? 604800);
  if (!Number.isFinite(seconds) || seconds < 0) {
    return `${secondsRaw ?? 604800} ${t("admin.productDetail.duration.sec")}`;
  }
  const formattedSec = seconds.toLocaleString();
  if (seconds >= 86400 && seconds % 86400 === 0) {
    return `${seconds / 86400} ${t("admin.productDetail.duration.days")} (${formattedSec} ${t("admin.productDetail.duration.sec")})`;
  }
  if (seconds >= 3600 && seconds % 3600 === 0) {
    return `${seconds / 3600} ${t("admin.productDetail.duration.hours")} (${formattedSec} ${t("admin.productDetail.duration.sec")})`;
  }
  if (seconds >= 60 && seconds % 60 === 0) {
    return `${seconds / 60} ${t("admin.productDetail.duration.min")} (${formattedSec} ${t("admin.productDetail.duration.sec")})`;
  }
  return `${formattedSec} ${t("admin.productDetail.duration.sec")}`;
}

function hasJsonContent(value: unknown): boolean {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value as Record<string, unknown>).length > 0
  );
}

// Switcher between products
const productSelectOptions = computed(() => {
  const list = admin.catalog.products as Array<Record<string, any>> | undefined;
  return (list ?? []).map((p) => ({
    label: `${p.name} (${p.code})`,
    value: p.id,
  }));
});

function onSelectProduct(newId: unknown) {
  if (newId && typeof newId === "string" && newId !== product.value?.id) {
    void router.push(`/admin/products/${newId}`);
  }
}

// Scoped records
const productFeatures = computed(() => {
  if (!product.value?.id) return [];
  const list = admin.catalog.features as Array<Record<string, any>> | undefined;
  return list?.filter((f) => f.productId === product.value?.id) ?? [];
});

const productFeatureIds = computed(() => {
  return new Set(productFeatures.value.map((f) => f.id));
});

const productPrices = computed(() => {
  if (productFeatureIds.value.size === 0) return [];
  const list = admin.catalog.prices as Array<Record<string, any>> | undefined;
  return list?.filter((p) => productFeatureIds.value.has(p.featureId)) ?? [];
});

const productRates = computed(() => {
  if (!product.value?.id) return [];
  const list = admin.catalog.rates as Array<Record<string, any>> | undefined;
  return list?.filter((r) => r.productId === product.value?.id) ?? [];
});

const productCreditPacks = computed(() => {
  if (!product.value?.id) return [];
  const list = admin.catalog.creditPacks as
    Array<Record<string, any>> | undefined;
  return list?.filter((cp) => cp.productId === product.value?.id) ?? [];
});

const productPlans = computed(() => {
  if (!product.value?.code) return [];
  const list = admin.catalog.plans as Array<Record<string, any>> | undefined;
  return (
    list?.filter(
      (p) =>
        Array.isArray(p.productScope) &&
        p.productScope.includes(product.value?.code),
    ) ?? []
  );
});

const productPlanIds = computed(() => {
  return new Set(productPlans.value.map((p) => p.id));
});

const productVersions = computed(() => {
  if (productPlanIds.value.size === 0) return [];
  const list = admin.catalog.versions as Array<Record<string, any>> | undefined;
  return list?.filter((v) => productPlanIds.value.has(v.planId)) ?? [];
});

const productRoutes = computed(() => {
  if (!product.value?.id) return [];
  const list = admin.catalog.productRoutes as
    Array<Record<string, any>> | undefined;
  return list?.filter((pr) => pr.productId === product.value?.id) ?? [];
});

const productMarkups = computed(() => {
  if (!product.value?.id) return [];
  const list = admin.catalog.markups as Array<Record<string, any>> | undefined;
  return list?.filter((m) => m.productId === product.value?.id) ?? [];
});

const productMargins = computed(() => {
  if (!product.value?.id) return [];
  const list = admin.catalog.margin as Array<Record<string, any>> | undefined;
  return list?.filter((mg) => mg.productId === product.value?.id) ?? [];
});

const productKeys = computed(() => {
  if (!product.value?.id) return [];
  const list = admin.catalog.keys as Array<Record<string, any>> | undefined;
  return list?.filter((k) => k.productId === product.value?.id) ?? [];
});

const productWebhooks = computed(() => {
  if (!product.value?.id) return [];
  const list = admin.catalog.webhookEndpoints as
    Array<Record<string, any>> | undefined;
  return list?.filter((wh) => wh.productId === product.value?.id) ?? [];
});

const productLimitPolicies = computed(() => {
  if (!product.value?.id) return [];
  const list = admin.catalog.limitPolicies as
    Array<Record<string, any>> | undefined;
  return list?.filter((lp) => lp.productId === product.value?.id) ?? [];
});

const productQuotaKeys = computed(() => {
  if (!product.value?.id) return [];
  const list = admin.catalog.quotaKeys as
    Array<Record<string, any>> | undefined;
  return list?.filter((qk) => qk.productId === product.value?.id) ?? [];
});

const productEntitlementKeys = computed(() => {
  if (!product.value?.id) return [];
  const list = admin.catalog.entitlementKeys as
    Array<Record<string, any>> | undefined;
  return list?.filter((ek) => ek.productId === product.value?.id) ?? [];
});

// Tabs
type TabKey = "overview" | "features" | "limits" | "plans" | "ai" | "keys";
const activeTab = ref<TabKey>("overview");

const tabs = computed(() => [
  {
    id: "overview" as TabKey,
    label: t("admin.productDetail.tabs.overview"),
    icon: "i-lucide-layout-dashboard",
  },
  {
    id: "features" as TabKey,
    label: t("admin.productDetail.tabs.features"),
    icon: "i-lucide-tag",
    count: productFeatures.value.length,
  },
  {
    id: "limits" as TabKey,
    label: t("admin.productDetail.tabs.limits"),
    icon: "i-lucide-gauge",
    count: productLimitPolicies.value.length + productQuotaKeys.value.length,
  },
  {
    id: "plans" as TabKey,
    label: t("admin.productDetail.tabs.plans"),
    icon: "i-lucide-layers",
    count: productPlans.value.length,
  },
  {
    id: "ai" as TabKey,
    label: t("admin.productDetail.tabs.ai"),
    icon: "i-lucide-cpu",
    count: productRoutes.value.length,
  },
  {
    id: "keys" as TabKey,
    label: t("admin.productDetail.tabs.keys"),
    icon: "i-lucide-key",
    count: productKeys.value.length + productWebhooks.value.length,
  },
]);

// Edit product name modal state
const isEditNameModalOpen = ref(false);
const editNameValue = ref("");
const isSavingName = ref(false);

function openEditNameModal() {
  editNameValue.value = String(product.value?.name ?? "");
  isEditNameModalOpen.value = true;
}

async function submitEditName() {
  if (!product.value?.id) return;
  const trimmed = editNameValue.value.trim();
  if (!trimmed || trimmed === product.value.name) return;
  isSavingName.value = true;
  try {
    const ok = await admin.updateEntity("product", product.value.id, ["name"], {
      name: trimmed,
    });
    if (ok) {
      isEditNameModalOpen.value = false;
    }
  } finally {
    isSavingName.value = false;
  }
}

// Quick status toggle confirmation modal
const isStatusConfirmOpen = ref(false);
const isUpdatingStatus = ref(false);
const nextStatus = computed<"active" | "disabled">(() =>
  product.value?.status === "active" ? "disabled" : "active",
);

async function confirmToggleStatus() {
  if (!product.value?.id) return;
  isUpdatingStatus.value = true;
  try {
    const ok = await admin.updateEntity(
      "product",
      product.value.id,
      ["status"],
      { status: nextStatus.value },
    );
    if (ok) {
      isStatusConfirmOpen.value = false;
    }
  } finally {
    isUpdatingStatus.value = false;
  }
}

const productModalScope = computed(() =>
  product.value
    ? { productId: product.value.id, productCode: product.value.code }
    : undefined,
);

// Edit product settings modal state
const isEditSettingsModalOpen = ref(false);
const editLateCommitWindowSec = ref(604800);
const editSettingsJson = ref("{}");
const editDisplayJson = ref("{}");
const settingsError = ref("");
const isSavingSettings = ref(false);

function openEditSettingsModal() {
  if (!product.value) return;
  settingsError.value = "";
  editLateCommitWindowSec.value = Number(
    product.value.lateCommitWindowSec ?? 604800,
  );
  editSettingsJson.value = JSON.stringify(
    product.value.settings ?? {},
    null,
    2,
  );
  editDisplayJson.value = JSON.stringify(product.value.display ?? {}, null, 2);
  isEditSettingsModalOpen.value = true;
}

async function submitEditSettings() {
  if (!product.value?.id) return;
  settingsError.value = "";
  let parsedSettings: Record<string, unknown>;
  let parsedDisplay: Record<string, unknown>;
  try {
    parsedSettings = JSON.parse(editSettingsJson.value || "{}");
    parsedDisplay = JSON.parse(editDisplayJson.value || "{}");
  } catch {
    settingsError.value = t("admin.invalidJson");
    return;
  }
  isSavingSettings.value = true;
  try {
    const ok = await admin.updateEntity(
      "product",
      product.value.id,
      ["lateCommitWindowSec", "settings", "display"],
      {
        lateCommitWindowSec: Number(editLateCommitWindowSec.value),
        settings: parsedSettings,
        display: parsedDisplay,
      },
    );
    if (ok) {
      isEditSettingsModalOpen.value = false;
    } else {
      settingsError.value = admin.error ? t(admin.error) : t("admin.failed");
    }
  } finally {
    isSavingSettings.value = false;
  }
}
</script>

<template>
  <div class="space-y-6">
    <!-- Breadcrumbs / Top navigation bar -->
    <AppBreadcrumb
      back-to="/admin/products"
      :back-label="t('admin.productDetail.backToProducts')"
      :current-label="product?.name ?? productId"
      :current-value="product?.id ?? productId"
      :switch-items="productSelectOptions"
      :switch-aria-label="t('admin.productDetail.switchProduct')"
      @select="onSelectProduct"
    />

    <!-- Product not found state -->
    <div v-if="!product" class="py-12">
      <AppEmptyState
        :title="t('admin.productDetail.notFound')"
        :description="t('admin.productDetail.notFoundDesc')"
        icon="i-lucide-package-x"
      >
        <template #actions>
          <UButton
            to="/admin/products"
            color="primary"
            icon="i-lucide-arrow-left"
          >
            {{ t("admin.productDetail.backToProducts") }}
          </UButton>
        </template>
      </AppEmptyState>
    </div>

    <!-- Product Loaded Content -->
    <div v-else class="space-y-6">
      <!-- Product Header Card -->
      <UCard>
        <div
          class="flex flex-col sm:flex-row sm:items-start justify-between gap-4"
        >
          <div class="flex items-start gap-3 min-w-0">
            <div class="p-2.5 rounded-lg bg-primary/10 text-primary shrink-0">
              <UIcon name="i-lucide-package" class="size-6" />
            </div>
            <div class="min-w-0 space-y-2">
              <div class="flex flex-wrap items-center gap-2">
                <div class="flex items-center gap-1">
                  <h1 class="text-xl font-bold tracking-tight">
                    {{ product.name }}
                  </h1>
                  <UButton
                    color="neutral"
                    variant="ghost"
                    size="xs"
                    icon="i-lucide-pencil"
                    :aria-label="t('admin.productDetail.editName')"
                    @click="openEditNameModal"
                  />
                </div>
                <UBadge
                  :color="product.status === 'active' ? 'success' : 'neutral'"
                  variant="subtle"
                  size="sm"
                >
                  {{ formatEnum(product.status) }}
                </UBadge>
                <UBadge color="neutral" variant="outline" size="sm">
                  {{ product.code }}
                </UBadge>
              </div>
              <div class="flex flex-col gap-1 text-xs text-muted">
                <div class="flex items-center gap-1.5 font-mono">
                  <span>ID:</span>
                  <AppCopyValue :value="product.id" />
                </div>
                <div
                  v-if="product.createdAt"
                  class="flex items-center gap-1 whitespace-nowrap"
                >
                  <span>{{ t("admin.fields.createdAt") }}:</span>
                  <AppDateTime :value="String(product.createdAt)" />
                </div>
              </div>
            </div>
          </div>

          <div class="flex items-center gap-2 shrink-0">
            <UButton
              :color="product.status === 'active' ? 'warning' : 'success'"
              variant="soft"
              size="sm"
              :icon="
                product.status === 'active'
                  ? 'i-lucide-pause-circle'
                  : 'i-lucide-play-circle'
              "
              @click="isStatusConfirmOpen = true"
            >
              {{
                product.status === "active"
                  ? t("admin.productDetail.deactivate")
                  : t("admin.productDetail.activate")
              }}
            </UButton>
          </div>
        </div>
      </UCard>

      <!-- Navigation Tabs -->
      <div
        class="flex flex-wrap items-center gap-2 border-b border-default pb-2"
      >
        <UButton
          v-for="tab in tabs"
          :key="tab.id"
          :variant="activeTab === tab.id ? 'solid' : 'ghost'"
          :color="activeTab === tab.id ? 'primary' : 'neutral'"
          size="sm"
          :icon="tab.icon"
          @click="activeTab = tab.id"
        >
          <span>{{ tab.label }}</span>
          <UBadge
            v-if="tab.count !== undefined"
            color="neutral"
            variant="subtle"
            size="xs"
            class="ml-1"
          >
            {{ tab.count }}
          </UBadge>
        </UButton>
      </div>

      <!-- Tab Content: Overview -->
      <div v-if="activeTab === 'overview'" class="space-y-6">
        <AppSection :title="t('admin.productDetail.settings')">
          <template #actions>
            <UButton
              color="neutral"
              variant="soft"
              size="xs"
              icon="i-lucide-pencil"
              @click="openEditSettingsModal"
            >
              {{ t("common.edit") }}
            </UButton>
          </template>
          <AppSettingRow
            :title="t('admin.productDetail.lateCommitWindow')"
            :description="t('admin.productDetail.lateCommitWindowHint')"
          >
            <UBadge color="neutral" variant="subtle" size="sm">
              {{ formatDuration(product.lateCommitWindowSec) }}
            </UBadge>
          </AppSettingRow>
          <USeparator />
          <AppSettingRow
            :title="t('admin.productDetail.customSettings')"
            :align="hasJsonContent(product.settings) ? 'start' : 'center'"
          >
            <div
              v-if="hasJsonContent(product.settings)"
              class="max-w-xl w-full"
            >
              <pre
                class="rounded-lg bg-muted/40 p-3 text-xs font-mono overflow-x-auto text-default"
                >{{ JSON.stringify(product.settings, null, 2) }}</pre>
            </div>
            <span v-else class="text-sm text-muted">
              {{ t("admin.productDetail.noCustomSettings") }}
            </span>
          </AppSettingRow>
          <USeparator />
          <AppSettingRow
            :title="t('admin.productDetail.displaySettings')"
            :description="t('admin.productDetail.displaySettingsHint')"
            :align="hasJsonContent(product.display) ? 'start' : 'center'"
          >
            <div v-if="hasJsonContent(product.display)" class="max-w-xl w-full">
              <pre
                class="rounded-lg bg-muted/40 p-3 text-xs font-mono overflow-x-auto text-default"
                >{{ JSON.stringify(product.display, null, 2) }}</pre>
            </div>
            <span v-else class="text-sm text-muted">
              {{ t("admin.productDetail.noDisplaySettings") }}
            </span>
          </AppSettingRow>
        </AppSection>
      </div>

      <!-- Tab Content: Features & Pricing -->
      <div v-else-if="activeTab === 'features'" class="space-y-6">
        <AdminDataTable
          section="features"
          :rows="productFeatures"
          :hide-columns="['id', 'productId']"
          :default-values="{ productId: product.id }"
          :locked-fields="['productId']"
          :scope="productModalScope"
        />

        <AdminDataTable
          section="entitlementKeys"
          :rows="productEntitlementKeys"
          :hide-columns="['id', 'productId']"
          :default-values="{ productId: product.id }"
          :locked-fields="['productId']"
          :scope="productModalScope"
        />

        <AdminDataTable
          section="prices"
          :rows="productPrices"
          :hide-columns="['id']"
          :scope="productModalScope"
        />

        <AdminDataTable
          section="rates"
          :rows="productRates"
          :hide-columns="['id', 'productId']"
          :default-values="{ productId: product.id }"
          :locked-fields="['productId']"
          :scope="productModalScope"
        />

        <AdminDataTable
          section="creditPacks"
          :rows="productCreditPacks"
          :hide-columns="['id', 'productId']"
          :default-values="{ productId: product.id }"
          :locked-fields="['productId']"
          :scope="productModalScope"
        />
      </div>

      <!-- Tab Content: Limits & Quotas -->
      <div v-else-if="activeTab === 'limits'" class="space-y-6">
        <AdminDataTable
          section="limitPolicies"
          :rows="productLimitPolicies"
          :hide-columns="['id', 'productId']"
          :default-values="{ productId: product.id }"
          :locked-fields="['productId']"
          :scope="productModalScope"
        />

        <AdminDataTable
          section="quotaKeys"
          :rows="productQuotaKeys"
          :hide-columns="['id', 'productId']"
          :default-values="{ productId: product.id }"
          :locked-fields="['productId']"
          :scope="productModalScope"
        />
      </div>

      <!-- Tab Content: Plans -->
      <div v-else-if="activeTab === 'plans'" class="space-y-6">
        <AdminDataTable
          section="plans"
          :rows="productPlans"
          :hide-columns="['id']"
          :default-values="{ productScope: [product.code] }"
          :scope="productModalScope"
        />

        <AdminDataTable
          section="versions"
          :rows="productVersions"
          :hide-columns="['id']"
          :scope="productModalScope"
        />
      </div>

      <!-- Tab Content: AI Models & Margins -->
      <div v-else-if="activeTab === 'ai'" class="space-y-6">
        <AdminDataTable
          section="productRoutes"
          :rows="productRoutes"
          :hide-columns="['productId']"
          :default-values="{ productId: product.id }"
          :locked-fields="['productId']"
          :scope="productModalScope"
        />

        <AdminDataTable
          section="markups"
          :rows="productMarkups"
          :hide-columns="['id', 'productId']"
          :default-values="{ productId: product.id }"
          :locked-fields="['productId']"
          :scope="productModalScope"
        />

        <AdminDataTable
          section="margin"
          :rows="productMargins"
          :hide-columns="['productId']"
          :can-create="false"
          :can-edit="false"
          :can-delete="false"
        />
      </div>

      <!-- Tab Content: API Keys & Webhooks -->
      <div v-else-if="activeTab === 'keys'" class="space-y-6">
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
        />
      </div>

      <!-- Modal for editing product name -->
      <UModal
        v-model:open="isEditNameModalOpen"
        :title="t('admin.productDetail.editNameTitle')"
      >
        <template #body>
          <form
            id="edit-product-name-form"
            class="space-y-4"
            @submit.prevent="submitEditName"
          >
            <UFormField :label="t('admin.fields.name')" required>
              <UInput v-model="editNameValue" class="w-full" autofocus />
            </UFormField>
          </form>
        </template>
        <template #footer>
          <div class="flex justify-end gap-2">
            <UButton
              color="neutral"
              variant="ghost"
              @click="isEditNameModalOpen = false"
            >
              {{ t("common.cancel") }}
            </UButton>
            <UButton
              type="submit"
              form="edit-product-name-form"
              color="primary"
              :loading="isSavingName"
              :disabled="
                !editNameValue.trim() || editNameValue.trim() === product.name
              "
            >
              {{ t("common.save") }}
            </UButton>
          </div>
        </template>
      </UModal>

      <!-- Modal for editing product settings -->
      <UModal
        v-model:open="isEditSettingsModalOpen"
        :title="t('admin.productDetail.settings')"
      >
        <template #body>
          <form
            id="edit-product-settings-form"
            class="space-y-4"
            @submit.prevent="submitEditSettings"
          >
            <UAlert
              v-if="settingsError"
              color="error"
              variant="subtle"
              :title="settingsError"
              icon="i-lucide-alert-circle"
            />
            <UFormField
              :label="t('admin.productDetail.lateCommitWindow')"
              required
            >
              <AppNumberInput
                v-model="editLateCommitWindowSec"
                :min="0"
                :step="60"
                required
              />
            </UFormField>
            <UFormField :label="t('admin.productDetail.customSettings')">
              <AppJsonTextarea v-model="editSettingsJson" :template="{}" />
            </UFormField>
            <UFormField :label="t('admin.productDetail.displaySettings')">
              <AppJsonTextarea v-model="editDisplayJson" :template="{}" />
            </UFormField>
          </form>
        </template>
        <template #footer>
          <div class="flex justify-end gap-2">
            <UButton
              color="neutral"
              variant="ghost"
              @click="isEditSettingsModalOpen = false"
            >
              {{ t("common.cancel") }}
            </UButton>
            <UButton
              type="submit"
              form="edit-product-settings-form"
              color="primary"
              :loading="isSavingSettings"
            >
              {{ t("common.save") }}
            </UButton>
          </div>
        </template>
      </UModal>

      <!-- Modal for confirming status toggle -->
      <UModal
        v-model:open="isStatusConfirmOpen"
        :title="
          product.status === 'active'
            ? t('admin.productDetail.deactivateTitle')
            : t('admin.productDetail.activateTitle')
        "
      >
        <template #body>
          <p class="text-sm text-muted">
            {{
              product.status === "active"
                ? t("admin.productDetail.deactivateConfirm", {
                    name: product.name,
                  })
                : t("admin.productDetail.activateConfirm", {
                    name: product.name,
                  })
            }}
          </p>
        </template>
        <template #footer>
          <div class="flex justify-end gap-2">
            <UButton
              color="neutral"
              variant="ghost"
              @click="isStatusConfirmOpen = false"
            >
              {{ t("common.cancel") }}
            </UButton>
            <UButton
              :color="product.status === 'active' ? 'warning' : 'success'"
              :loading="isUpdatingStatus"
              @click="confirmToggleStatus"
            >
              {{
                product.status === "active"
                  ? t("admin.productDetail.deactivate")
                  : t("admin.productDetail.activate")
              }}
            </UButton>
          </div>
        </template>
      </UModal>
    </div>
  </div>
</template>
