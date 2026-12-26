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

const productAiModels = computed(() => {
  if (!product.value?.id) return [];
  const list = admin.catalog.productAiModels as
    Array<Record<string, any>> | undefined;
  return list?.filter((pm) => pm.productId === product.value?.id) ?? [];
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
type TabKey = "economy" | "limits" | "settings";
const validTabs = new Set<TabKey>(["economy", "limits", "settings"]);
function resolveInitialTab(): TabKey {
  const q = String(route.query.tab ?? "");
  return validTabs.has(q as TabKey) ? (q as TabKey) : "economy";
}
const activeTab = ref<TabKey>(resolveInitialTab());
watch(
  () => route.query.tab,
  (tab) => {
    const q = String(tab ?? "");
    if (validTabs.has(q as TabKey)) {
      activeTab.value = q as TabKey;
    }
  },
);

const tabs = computed(() => [
  {
    id: "economy" as TabKey,
    label: t("admin.productDetail.tabs.economy"),
    icon: "i-lucide-coins",
    count:
      productFeatures.value.length +
      productPlans.value.length +
      productAiModels.value.length +
      productRates.value.length +
      productCreditPacks.value.length,
  },
  {
    id: "limits" as TabKey,
    label: t("admin.productDetail.tabs.limits"),
    icon: "i-lucide-gauge",
    count:
      productLimitPolicies.value.length +
      productQuotaKeys.value.length +
      productEntitlementKeys.value.length,
  },
  {
    id: "settings" as TabKey,
    label: t("admin.productDetail.tabs.settings"),
    icon: "i-lucide-settings",
    count: productKeys.value.length + productWebhooks.value.length,
  },
]);

interface ProductDisplayConfig {
  iconUrl?: string;
  accentColor?: string;
  title?: { ru?: string; "en-US"?: string };
  shortDescription?: { ru?: string; "en-US"?: string };
  appUrl?: string;
  docsUrl?: string;
  supportUrl?: string;
  creditUnitLabel?: { ru?: string; "en-US"?: string };
}

function readLocalizedMap(
  value: unknown,
): { ru?: string; "en-US"?: string } | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const obj = value as Record<string, unknown>;
  const ru = typeof obj.ru === "string" ? obj.ru.trim() : "";
  const enUs = typeof obj["en-US"] === "string" ? obj["en-US"].trim() : "";
  if (!ru && !enUs) return undefined;
  return {
    ...(ru ? { ru } : {}),
    ...(enUs ? { "en-US": enUs } : {}),
  };
}

const productDisplay = computed<ProductDisplayConfig>(() => {
  const raw = product.value?.display;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  const obj = raw as Record<string, unknown>;
  return {
    iconUrl: typeof obj.iconUrl === "string" ? obj.iconUrl.trim() : undefined,
    accentColor:
      typeof obj.accentColor === "string" ? obj.accentColor.trim() : undefined,
    title: readLocalizedMap(obj.title),
    shortDescription: readLocalizedMap(obj.shortDescription),
    appUrl: typeof obj.appUrl === "string" ? obj.appUrl.trim() : undefined,
    docsUrl: typeof obj.docsUrl === "string" ? obj.docsUrl.trim() : undefined,
    supportUrl:
      typeof obj.supportUrl === "string" ? obj.supportUrl.trim() : undefined,
    creditUnitLabel: readLocalizedMap(obj.creditUnitLabel),
  };
});

const iconLoadError = ref(false);
watch(
  () => productDisplay.value.iconUrl,
  () => {
    iconLoadError.value = false;
  },
);
const hasValidIcon = computed(
  () => Boolean(productDisplay.value.iconUrl) && !iconLoadError.value,
);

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
  isEditSettingsModalOpen.value = true;
}

async function submitEditSettings() {
  if (!product.value?.id) return;
  settingsError.value = "";
  let parsedSettings: Record<string, unknown>;
  try {
    parsedSettings = JSON.parse(editSettingsJson.value || "{}");
  } catch {
    settingsError.value = t("admin.invalidJson");
    return;
  }
  isSavingSettings.value = true;
  try {
    const ok = await admin.updateEntity(
      "product",
      product.value.id,
      ["lateCommitWindowSec", "settings"],
      {
        lateCommitWindowSec: Number(editLateCommitWindowSec.value),
        settings: parsedSettings,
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

// Edit product display settings modal state
const isEditDisplayModalOpen = ref(false);
const editDisplayIconUrl = ref("");
const editDisplayAccentColor = ref("");
const editDisplayTitleRu = ref("");
const editDisplayTitleEn = ref("");
const editDisplayDescRu = ref("");
const editDisplayDescEn = ref("");
const editDisplayAppUrl = ref("");
const editDisplayDocsUrl = ref("");
const editDisplaySupportUrl = ref("");
const editDisplayCreditUnitRu = ref("");
const editDisplayCreditUnitEn = ref("");
const displayError = ref("");
const isSavingDisplay = ref(false);

function openEditDisplayModal() {
  if (!product.value) return;
  displayError.value = "";
  const d = productDisplay.value;
  editDisplayIconUrl.value = d.iconUrl ?? "";
  editDisplayAccentColor.value = d.accentColor ?? "";
  editDisplayTitleRu.value = d.title?.ru ?? "";
  editDisplayTitleEn.value = d.title?.["en-US"] ?? "";
  editDisplayDescRu.value = d.shortDescription?.ru ?? "";
  editDisplayDescEn.value = d.shortDescription?.["en-US"] ?? "";
  editDisplayAppUrl.value = d.appUrl ?? "";
  editDisplayDocsUrl.value = d.docsUrl ?? "";
  editDisplaySupportUrl.value = d.supportUrl ?? "";
  editDisplayCreditUnitRu.value = d.creditUnitLabel?.ru ?? "";
  editDisplayCreditUnitEn.value = d.creditUnitLabel?.["en-US"] ?? "";
  isEditDisplayModalOpen.value = true;
}

async function submitEditDisplay() {
  if (!product.value?.id) return;
  displayError.value = "";
  const existing =
    product.value.display &&
    typeof product.value.display === "object" &&
    !Array.isArray(product.value.display)
      ? { ...(product.value.display as Record<string, unknown>) }
      : {};

  const setOrDelete = (key: string, val: string) => {
    const trimmed = val.trim();
    if (trimmed) {
      existing[key] = trimmed;
    } else {
      delete existing[key];
    }
  };

  const setOrDeleteLocalized = (key: string, ru: string, en: string) => {
    const ruTrimmed = ru.trim();
    const enTrimmed = en.trim();
    if (ruTrimmed || enTrimmed) {
      existing[key] = {
        ...(ruTrimmed ? { ru: ruTrimmed } : {}),
        ...(enTrimmed ? { "en-US": enTrimmed } : {}),
      };
    } else {
      delete existing[key];
    }
  };

  setOrDelete("iconUrl", editDisplayIconUrl.value);
  setOrDelete("accentColor", editDisplayAccentColor.value);
  setOrDeleteLocalized(
    "title",
    editDisplayTitleRu.value,
    editDisplayTitleEn.value,
  );
  setOrDeleteLocalized(
    "shortDescription",
    editDisplayDescRu.value,
    editDisplayDescEn.value,
  );
  setOrDelete("appUrl", editDisplayAppUrl.value);
  setOrDelete("docsUrl", editDisplayDocsUrl.value);
  setOrDelete("supportUrl", editDisplaySupportUrl.value);
  setOrDeleteLocalized(
    "creditUnitLabel",
    editDisplayCreditUnitRu.value,
    editDisplayCreditUnitEn.value,
  );

  isSavingDisplay.value = true;
  try {
    const ok = await admin.updateEntity(
      "product",
      product.value.id,
      ["display"],
      { display: existing },
    );
    if (ok) {
      isEditDisplayModalOpen.value = false;
    } else {
      displayError.value = admin.error ? t(admin.error) : t("admin.failed");
    }
  } finally {
    isSavingDisplay.value = false;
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
            <div
              v-if="hasValidIcon"
              class="size-11 rounded-lg border border-default bg-muted/20 overflow-hidden shrink-0 flex items-center justify-center"
            >
              <img
                :src="productDisplay.iconUrl"
                :alt="product.name"
                class="size-full object-cover"
                @error="iconLoadError = true"
              />
            </div>
            <div
              v-else
              class="size-11 rounded-lg border border-dashed border-default bg-muted/30 text-muted shrink-0 flex items-center justify-center"
              :title="t('admin.productDetail.display.noIcon')"
              :aria-label="t('admin.productDetail.display.noIcon')"
            >
              <UIcon name="i-lucide-image-off" class="size-5" />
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

      <!-- Tab Content: Economy (Features, Plans, AI Models + Markup + Margin, Rates, Credit Packs) -->
      <div v-if="activeTab === 'economy'" class="space-y-6">
        <AdminDataTable
          section="features"
          :rows="productFeatures"
          :hide-columns="['id', 'productId']"
          :default-values="{ productId: product.id }"
          :locked-fields="['productId']"
          :scope="productModalScope"
          :can-edit="false"
          :can-delete="false"
          row-clickable
        />

        <AdminDataTable
          section="plans"
          :rows="productPlans"
          :hide-columns="['id']"
          :default-values="{ productScope: [product.code] }"
          :scope="productModalScope"
          :can-edit="false"
          :can-delete="false"
          row-clickable
        />

        <AdminProductAiModelsCard
          :product-id="product.id"
          :product-models="productAiModels"
          :markups="productMarkups"
          :margins="productMargins"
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

      <!-- Tab Content: Limits, Quotas & Entitlements -->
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

        <AdminDataTable
          section="entitlementKeys"
          :rows="productEntitlementKeys"
          :hide-columns="['id', 'productId']"
          :default-values="{ productId: product.id }"
          :locked-fields="['productId']"
          :scope="productModalScope"
        />
      </div>

      <!-- Tab Content: Integration & Settings -->
      <div v-else-if="activeTab === 'settings'" class="space-y-6">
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

        <AppSection :title="t('admin.productDetail.display.sectionTitle')">
          <template #actions>
            <UButton
              color="neutral"
              variant="soft"
              size="xs"
              icon="i-lucide-pencil"
              @click="openEditDisplayModal"
            >
              {{ t("common.edit") }}
            </UButton>
          </template>
          <AppSettingRow
            :title="t('admin.productDetail.display.iconUrl')"
            :description="t('admin.productDetail.display.iconUrlHint')"
          >
            <div v-if="productDisplay.iconUrl" class="flex items-center gap-2">
              <img
                v-if="!iconLoadError"
                :src="productDisplay.iconUrl"
                :alt="product.name"
                class="size-7 rounded border border-default object-cover shrink-0"
              />
              <span class="text-xs font-mono text-muted truncate max-w-xs">
                {{ productDisplay.iconUrl }}
              </span>
            </div>
            <span v-else class="text-sm text-muted">
              {{ t("admin.productDetail.display.notSet") }}
            </span>
          </AppSettingRow>
          <USeparator />
          <AppSettingRow
            :title="t('admin.productDetail.display.accentColor')"
            :description="t('admin.productDetail.display.accentColorHint')"
          >
            <div
              v-if="productDisplay.accentColor"
              class="flex items-center gap-2"
            >
              <span
                class="size-4 rounded-full border border-default shrink-0"
                :style="{ backgroundColor: productDisplay.accentColor }"
              />
              <span class="text-xs font-mono">
                {{ productDisplay.accentColor }}
              </span>
            </div>
            <span v-else class="text-sm text-muted">
              {{ t("admin.productDetail.display.notSet") }}
            </span>
          </AppSettingRow>
          <USeparator />
          <AppSettingRow
            :title="t('admin.productDetail.display.publicTitle')"
            :description="t('admin.productDetail.display.publicTitleHint')"
          >
            <div
              v-if="productDisplay.title"
              class="flex flex-col items-end gap-0.5 text-sm"
            >
              <span v-if="productDisplay.title.ru">
                <span class="text-xs text-muted mr-1">RU:</span>
                {{ productDisplay.title.ru }}
              </span>
              <span v-if="productDisplay.title['en-US']">
                <span class="text-xs text-muted mr-1">EN:</span>
                {{ productDisplay.title["en-US"] }}
              </span>
            </div>
            <span v-else class="text-sm text-muted">
              {{ t("admin.productDetail.display.notSet") }}
            </span>
          </AppSettingRow>
          <USeparator />
          <AppSettingRow
            :title="t('admin.productDetail.display.shortDescription')"
            :description="t('admin.productDetail.display.shortDescriptionHint')"
          >
            <div
              v-if="productDisplay.shortDescription"
              class="flex flex-col items-end gap-0.5 text-sm max-w-md text-right"
            >
              <span v-if="productDisplay.shortDescription.ru">
                <span class="text-xs text-muted mr-1">RU:</span>
                {{ productDisplay.shortDescription.ru }}
              </span>
              <span v-if="productDisplay.shortDescription['en-US']">
                <span class="text-xs text-muted mr-1">EN:</span>
                {{ productDisplay.shortDescription["en-US"] }}
              </span>
            </div>
            <span v-else class="text-sm text-muted">
              {{ t("admin.productDetail.display.notSet") }}
            </span>
          </AppSettingRow>
          <USeparator />
          <AppSettingRow
            :title="t('admin.productDetail.display.links')"
            :description="t('admin.productDetail.display.linksHint')"
          >
            <div
              v-if="
                productDisplay.appUrl ||
                productDisplay.docsUrl ||
                productDisplay.supportUrl
              "
              class="flex flex-col items-end gap-1 text-xs font-mono"
            >
              <a
                v-if="productDisplay.appUrl"
                :href="productDisplay.appUrl"
                target="_blank"
                rel="noopener noreferrer"
                class="text-primary hover:underline truncate max-w-xs"
              >
                {{ t("admin.productDetail.display.appUrl") }}:
                {{ productDisplay.appUrl }}
              </a>
              <a
                v-if="productDisplay.docsUrl"
                :href="productDisplay.docsUrl"
                target="_blank"
                rel="noopener noreferrer"
                class="text-primary hover:underline truncate max-w-xs"
              >
                {{ t("admin.productDetail.display.docsUrl") }}:
                {{ productDisplay.docsUrl }}
              </a>
              <a
                v-if="productDisplay.supportUrl"
                :href="productDisplay.supportUrl"
                target="_blank"
                rel="noopener noreferrer"
                class="text-primary hover:underline truncate max-w-xs"
              >
                {{ t("admin.productDetail.display.supportUrl") }}:
                {{ productDisplay.supportUrl }}
              </a>
            </div>
            <span v-else class="text-sm text-muted">
              {{ t("admin.productDetail.display.notSet") }}
            </span>
          </AppSettingRow>
          <USeparator />
          <AppSettingRow
            :title="t('admin.productDetail.display.creditUnitLabel')"
            :description="t('admin.productDetail.display.creditUnitLabelHint')"
          >
            <div
              v-if="productDisplay.creditUnitLabel"
              class="flex flex-col items-end gap-0.5 text-sm"
            >
              <span v-if="productDisplay.creditUnitLabel.ru">
                <span class="text-xs text-muted mr-1">RU:</span>
                {{ productDisplay.creditUnitLabel.ru }}
              </span>
              <span v-if="productDisplay.creditUnitLabel['en-US']">
                <span class="text-xs text-muted mr-1">EN:</span>
                {{ productDisplay.creditUnitLabel["en-US"] }}
              </span>
            </div>
            <span v-else class="text-sm text-muted">
              {{ t("admin.productDetail.display.notSet") }}
            </span>
          </AppSettingRow>
        </AppSection>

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
        </AppSection>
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

      <!-- Modal for editing product display settings -->
      <UModal
        v-model:open="isEditDisplayModalOpen"
        :title="t('admin.productDetail.display.sectionTitle')"
      >
        <template #body>
          <form
            id="edit-product-display-form"
            class="space-y-4"
            @submit.prevent="submitEditDisplay"
          >
            <UAlert
              v-if="displayError"
              color="error"
              variant="subtle"
              :title="displayError"
              icon="i-lucide-alert-circle"
            />
            <UFormField
              :label="t('admin.productDetail.display.iconUrl')"
              :hint="t('admin.productDetail.display.iconUrlHint')"
            >
              <UInput
                v-model="editDisplayIconUrl"
                type="url"
                placeholder="https://example.com/icon.png"
                class="w-full"
              />
            </UFormField>
            <UFormField
              :label="t('admin.productDetail.display.accentColor')"
              :hint="t('admin.productDetail.display.accentColorHint')"
            >
              <div class="flex items-center gap-2">
                <input
                  v-model="editDisplayAccentColor"
                  type="color"
                  class="h-9 w-11 rounded border border-default bg-transparent p-0.5 cursor-pointer"
                />
                <UInput
                  v-model="editDisplayAccentColor"
                  placeholder="#6366f1"
                  class="flex-1 font-mono"
                />
              </div>
            </UFormField>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <UFormField
                :label="t('admin.productDetail.display.publicTitleRu')"
              >
                <UInput v-model="editDisplayTitleRu" class="w-full" />
              </UFormField>
              <UFormField
                :label="t('admin.productDetail.display.publicTitleEn')"
              >
                <UInput v-model="editDisplayTitleEn" class="w-full" />
              </UFormField>
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <UFormField
                :label="t('admin.productDetail.display.shortDescriptionRu')"
              >
                <UTextarea
                  v-model="editDisplayDescRu"
                  :rows="2"
                  class="w-full"
                />
              </UFormField>
              <UFormField
                :label="t('admin.productDetail.display.shortDescriptionEn')"
              >
                <UTextarea
                  v-model="editDisplayDescEn"
                  :rows="2"
                  class="w-full"
                />
              </UFormField>
            </div>
            <UFormField :label="t('admin.productDetail.display.appUrl')">
              <UInput
                v-model="editDisplayAppUrl"
                type="url"
                placeholder="https://app.example.com"
                class="w-full"
              />
            </UFormField>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <UFormField :label="t('admin.productDetail.display.docsUrl')">
                <UInput
                  v-model="editDisplayDocsUrl"
                  type="url"
                  placeholder="https://docs.example.com"
                  class="w-full"
                />
              </UFormField>
              <UFormField :label="t('admin.productDetail.display.supportUrl')">
                <UInput
                  v-model="editDisplaySupportUrl"
                  type="url"
                  placeholder="https://support.example.com"
                  class="w-full"
                />
              </UFormField>
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <UFormField
                :label="t('admin.productDetail.display.creditUnitLabelRu')"
              >
                <UInput
                  v-model="editDisplayCreditUnitRu"
                  placeholder="кредиты"
                  class="w-full"
                />
              </UFormField>
              <UFormField
                :label="t('admin.productDetail.display.creditUnitLabelEn')"
              >
                <UInput
                  v-model="editDisplayCreditUnitEn"
                  placeholder="credits"
                  class="w-full"
                />
              </UFormField>
            </div>
          </form>
        </template>
        <template #footer>
          <div class="flex justify-end gap-2">
            <UButton
              color="neutral"
              variant="ghost"
              @click="isEditDisplayModalOpen = false"
            >
              {{ t("common.cancel") }}
            </UButton>
            <UButton
              type="submit"
              form="edit-product-display-form"
              color="primary"
              :loading="isSavingDisplay"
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
