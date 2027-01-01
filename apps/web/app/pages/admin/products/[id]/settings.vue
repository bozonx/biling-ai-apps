<script setup lang="ts">
definePageMeta({ layout: "admin" });

const { t, locale } = useI18n();
const admin = useAdminStore();
const auth = useAuthStore();
const { product, productModalScope, productRates, productPlans } =
  useAdminProduct();

useHead({
  title: () =>
    product.value
      ? `${product.value.name} · ${t("admin.nav.product.settings")}`
      : t("admin.nav.product.settings"),
});

function formatEnum(value: unknown): string {
  const str = String(value ?? "");
  if (!str) return "";
  return t(localeKeyFor(adminValues, str));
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

interface ProductDisplayConfig {
  iconUrl?: string;
  title?: { ru?: string; "en-US"?: string };
  shortDescription?: { ru?: string; "en-US"?: string };
  docsUrl?: { ru?: string; "en-US"?: string };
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

function readLocalizedUrl(
  value: unknown,
): { ru?: string; "en-US"?: string } | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? { "en-US": trimmed } : undefined;
  }
  return readLocalizedMap(value);
}

const productDisplay = computed<ProductDisplayConfig>(() => {
  const raw = product.value?.display;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  return {
    iconUrl: typeof obj.iconUrl === "string" ? obj.iconUrl.trim() : undefined,
    title: readLocalizedMap(obj.title),
    shortDescription: readLocalizedMap(obj.shortDescription),
    docsUrl: readLocalizedUrl(obj.docsUrl),
  };
});

const iconLoadError = ref(false);
watch(
  () => productDisplay.value.iconUrl,
  () => {
    iconLoadError.value = false;
  },
);

const nextRateVersion = computed(() => {
  if (!productRates.value.length) return 1;
  return (
    Math.max(
      ...productRates.value.map(
        (r: Record<string, any>) => Number(r.version) || 0,
      ),
    ) + 1
  );
});

// Edit name modal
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
    if (ok) isEditNameModalOpen.value = false;
  } finally {
    isSavingName.value = false;
  }
}

// Toggle status modal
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
    if (ok) isStatusConfirmOpen.value = false;
  } finally {
    isUpdatingStatus.value = false;
  }
}

const NO_DEFAULT_PLAN = "__none__";
type DebtPolicy = "carry_over" | "forgive_on_renewal";

interface ParsedWelcomeGrant {
  creditsMilli: string;
  validityDays: number | null;
}

const parsedProductSettings = computed<{
  defaultPlanId: string | null;
  debtPolicy: DebtPolicy;
  welcomeGrant: ParsedWelcomeGrant | null;
  extraSettings: Record<string, unknown>;
}>(() => {
  const raw = product.value?.settings;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      defaultPlanId: null,
      debtPolicy: "carry_over",
      welcomeGrant: null,
      extraSettings: {},
    };
  }
  const obj = raw as Record<string, unknown>;
  const defaultPlanId =
    typeof obj.defaultPlanId === "string" && obj.defaultPlanId.trim()
      ? obj.defaultPlanId.trim()
      : null;
  const debtPolicy: DebtPolicy =
    obj.debtPolicy === "forgive_on_renewal"
      ? "forgive_on_renewal"
      : "carry_over";

  let welcomeGrant: ParsedWelcomeGrant | null = null;
  const rawWg = obj.welcomeGrant;
  if (rawWg && typeof rawWg === "object" && !Array.isArray(rawWg)) {
    const wg = rawWg as Record<string, unknown>;
    const rawCredits = wg.creditsMilli;
    let creditsMilli: string | null = null;
    if (typeof rawCredits === "string" && /^[1-9][0-9]*$/.test(rawCredits)) {
      creditsMilli = rawCredits;
    } else if (
      typeof rawCredits === "number" &&
      Number.isSafeInteger(rawCredits) &&
      rawCredits > 0
    ) {
      creditsMilli = String(rawCredits);
    }
    if (creditsMilli) {
      const rawDays = wg.validityDays;
      const validityDays =
        typeof rawDays === "number" &&
        Number.isSafeInteger(rawDays) &&
        rawDays > 0
          ? rawDays
          : null;
      welcomeGrant = { creditsMilli, validityDays };
    }
  }

  const extraSettings: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === "defaultPlanId" || k === "welcomeGrant" || k === "debtPolicy")
      continue;
    extraSettings[k] = v;
  }

  return { defaultPlanId, debtPolicy, welcomeGrant, extraSettings };
});

const debtPolicyOptionItems = computed(() => [
  {
    label: t("admin.productDetail.debtPolicyOptions.carry_over"),
    value: "carry_over" as DebtPolicy,
  },
  {
    label: t("admin.productDetail.debtPolicyOptions.forgive_on_renewal"),
    value: "forgive_on_renewal" as DebtPolicy,
  },
]);

const defaultPlanOptionItems = computed(() => [
  { label: t("admin.productDetail.defaultPlanNone"), value: NO_DEFAULT_PLAN },
  ...productPlans.value.map((p: Record<string, any>) => ({
    label: `${String(p.name ?? p.code)} (${String(p.code ?? "")})`,
    value: String(p.id),
  })),
]);

const resolvedDefaultPlanLabel = computed(() => {
  const id = parsedProductSettings.value.defaultPlanId;
  if (!id) return null;
  const found = productPlans.value.find(
    (p: Record<string, any>) => String(p.id) === id,
  );
  if (found) {
    return `${String(found.name ?? found.code)} (${String(found.code ?? "")})`;
  }
  return id;
});

// Edit settings modal
const isEditSettingsModalOpen = ref(false);
const editLateCommitWindowSec = ref(604800);
const editDefaultPlanId = ref(NO_DEFAULT_PLAN);
const editDebtPolicy = ref<DebtPolicy>("carry_over");
const editWelcomeGrantEnabled = ref(false);
const editWelcomeGrantCredits = ref("100");
const editWelcomeGrantValidityDays = ref<number | string>("");
const editExtraSettingsJson = ref("{}");
const showExtraSettingsEditor = ref(false);
const isSavingSettings = ref(false);
const settingsError = ref("");

function openEditSettingsModal() {
  const parsed = parsedProductSettings.value;
  editLateCommitWindowSec.value = Number(
    product.value?.lateCommitWindowSec ?? 604800,
  );
  editDefaultPlanId.value = parsed.defaultPlanId ?? NO_DEFAULT_PLAN;
  editDebtPolicy.value = parsed.debtPolicy;
  if (parsed.welcomeGrant) {
    editWelcomeGrantEnabled.value = true;
    editWelcomeGrantCredits.value = String(
      Number(parsed.welcomeGrant.creditsMilli) / 1000,
    );
    editWelcomeGrantValidityDays.value = parsed.welcomeGrant.validityDays ?? "";
  } else {
    editWelcomeGrantEnabled.value = false;
    editWelcomeGrantCredits.value = "100";
    editWelcomeGrantValidityDays.value = "";
  }
  const hasExtra = hasJsonContent(parsed.extraSettings);
  editExtraSettingsJson.value = hasExtra
    ? JSON.stringify(parsed.extraSettings, null, 2)
    : "{}";
  showExtraSettingsEditor.value = hasExtra;
  settingsError.value = "";
  isEditSettingsModalOpen.value = true;
}

async function submitEditSettings() {
  if (!product.value?.id) return;
  settingsError.value = "";

  let nextSettings: Record<string, unknown> = {};
  try {
    const trimmed = editExtraSettingsJson.value.trim();
    if (trimmed) {
      const parsed = JSON.parse(trimmed);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        settingsError.value = t("admin.invalidJson");
        return;
      }
      nextSettings = { ...(parsed as Record<string, unknown>) };
      delete nextSettings.defaultPlanId;
      delete nextSettings.debtPolicy;
      delete nextSettings.welcomeGrant;
    }
  } catch {
    settingsError.value = t("admin.invalidJson");
    return;
  }

  if (editDefaultPlanId.value && editDefaultPlanId.value !== NO_DEFAULT_PLAN) {
    nextSettings.defaultPlanId = editDefaultPlanId.value;
  }

  if (editDebtPolicy.value === "forgive_on_renewal") {
    nextSettings.debtPolicy = "forgive_on_renewal";
  }

  if (editWelcomeGrantEnabled.value) {
    const creditsNum = Number(
      String(editWelcomeGrantCredits.value).trim().replace(",", "."),
    );
    const creditsMilli = Math.round(creditsNum * 1000);
    if (!Number.isFinite(creditsNum) || creditsMilli <= 0) {
      settingsError.value = t("admin.productDetail.welcomeGrantCreditsInvalid");
      return;
    }
    const wg: Record<string, unknown> = { creditsMilli };
    const rawDays = String(editWelcomeGrantValidityDays.value ?? "").trim();
    if (rawDays !== "") {
      const days = Number(rawDays);
      if (!Number.isInteger(days) || days < 1) {
        settingsError.value = t(
          "admin.productDetail.welcomeGrantValidityDaysInvalid",
        );
        return;
      }
      wg.validityDays = days;
    }
    nextSettings.welcomeGrant = wg;
  }

  isSavingSettings.value = true;
  try {
    const ok = await admin.updateEntity(
      "product",
      product.value.id,
      ["lateCommitWindowSec", "settings"],
      {
        lateCommitWindowSec: Number(editLateCommitWindowSec.value),
        settings: nextSettings,
      },
    );
    if (ok) isEditSettingsModalOpen.value = false;
  } finally {
    isSavingSettings.value = false;
  }
}

// Edit display modal
const isEditDisplayModalOpen = ref(false);
const editDisplayLocale = ref<"ru" | "en-US">("ru");
const editDisplayIconUrl = ref("");
const editDisplayTitleRu = ref("");
const editDisplayTitleEn = ref("");
const editDisplayDescRu = ref("");
const editDisplayDescEn = ref("");
const editDisplayDocsUrlRu = ref("");
const editDisplayDocsUrlEn = ref("");
const isSavingDisplay = ref(false);
const displayError = ref("");

const editDisplayLocaleItems = [
  { label: "Русский (ru)", value: "ru" },
  { label: "English (en-US)", value: "en-US" },
];

function openEditDisplayModal() {
  const d = productDisplay.value;
  editDisplayIconUrl.value = d.iconUrl ?? "";
  editDisplayTitleRu.value = d.title?.ru ?? "";
  editDisplayTitleEn.value = d.title?.["en-US"] ?? "";
  editDisplayDescRu.value = d.shortDescription?.ru ?? "";
  editDisplayDescEn.value = d.shortDescription?.["en-US"] ?? "";
  editDisplayDocsUrlRu.value = d.docsUrl?.ru ?? "";
  editDisplayDocsUrlEn.value = d.docsUrl?.["en-US"] ?? "";
  displayError.value = "";
  isEditDisplayModalOpen.value = true;
}

async function submitEditDisplay() {
  if (!product.value?.id) return;
  displayError.value = "";
  const nextDisplay: Record<string, unknown> = {};
  if (editDisplayIconUrl.value.trim()) {
    nextDisplay.iconUrl = editDisplayIconUrl.value.trim();
  }
  const titleMap: Record<string, string> = {};
  if (editDisplayTitleRu.value.trim())
    titleMap.ru = editDisplayTitleRu.value.trim();
  if (editDisplayTitleEn.value.trim())
    titleMap["en-US"] = editDisplayTitleEn.value.trim();
  if (Object.keys(titleMap).length > 0) nextDisplay.title = titleMap;

  const descMap: Record<string, string> = {};
  if (editDisplayDescRu.value.trim())
    descMap.ru = editDisplayDescRu.value.trim();
  if (editDisplayDescEn.value.trim())
    descMap["en-US"] = editDisplayDescEn.value.trim();
  if (Object.keys(descMap).length > 0) nextDisplay.shortDescription = descMap;

  const docsMap: Record<string, string> = {};
  if (editDisplayDocsUrlRu.value.trim())
    docsMap.ru = editDisplayDocsUrlRu.value.trim();
  if (editDisplayDocsUrlEn.value.trim())
    docsMap["en-US"] = editDisplayDocsUrlEn.value.trim();
  if (Object.keys(docsMap).length > 0) nextDisplay.docsUrl = docsMap;

  isSavingDisplay.value = true;
  try {
    const ok = await admin.updateEntity(
      "product",
      product.value.id,
      ["display"],
      { display: nextDisplay },
    );
    if (ok) {
      isEditDisplayModalOpen.value = false;
      if (auth.isSignedIn) {
        void auth.resolve(true);
      }
    }
  } finally {
    isSavingDisplay.value = false;
  }
}
</script>

<template>
  <div class="space-y-6">
    <AppPageHeader :title="t('admin.nav.product.settings')" />

    <template v-if="product">
      <AppSection :title="t('admin.productDetail.general')">
        <AppSettingRow :title="t('admin.fields.name')">
          <div class="flex items-center gap-2">
            <span class="text-sm font-medium">{{ product.name }}</span>
            <UButton
              color="neutral"
              variant="soft"
              size="xs"
              icon="i-lucide-pencil"
              @click="openEditNameModal"
            >
              {{ t("common.edit") }}
            </UButton>
          </div>
        </AppSettingRow>
        <USeparator />
        <AppSettingRow :title="t('admin.fields.status')">
          <div class="flex items-center gap-2">
            <UBadge
              :color="product.status === 'active' ? 'success' : 'neutral'"
              variant="subtle"
              size="sm"
            >
              {{ formatEnum(product.status) }}
            </UBadge>
            <UButton
              :color="product.status === 'active' ? 'warning' : 'success'"
              variant="soft"
              size="xs"
              @click="isStatusConfirmOpen = true"
            >
              {{
                product.status === "active"
                  ? t("admin.productDetail.deactivate")
                  : t("admin.productDetail.activate")
              }}
            </UButton>
          </div>
        </AppSettingRow>
      </AppSection>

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
        <AppSettingRow :title="t('admin.productDetail.display.iconUrl')">
          <div v-if="productDisplay.iconUrl" class="flex items-center gap-2">
            <img
              v-if="!iconLoadError"
              :src="productDisplay.iconUrl"
              :alt="product.name"
              class="size-7 rounded border border-default object-cover shrink-0"
              @error="iconLoadError = true"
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
        <AppSettingRow :title="t('admin.productDetail.display.publicTitle')">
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
        <AppSettingRow :title="t('admin.productDetail.display.docsUrl')">
          <div
            v-if="productDisplay.docsUrl"
            class="flex flex-col items-end gap-1 text-xs font-mono"
          >
            <a
              v-if="productDisplay.docsUrl.ru"
              :href="productDisplay.docsUrl.ru"
              target="_blank"
              rel="noopener noreferrer"
              class="text-primary hover:underline truncate max-w-xs"
            >
              <span class="text-muted mr-1 font-sans">RU:</span>
              {{ productDisplay.docsUrl.ru }}
            </a>
            <a
              v-if="productDisplay.docsUrl['en-US']"
              :href="productDisplay.docsUrl['en-US']"
              target="_blank"
              rel="noopener noreferrer"
              class="text-primary hover:underline truncate max-w-xs"
            >
              <span class="text-muted mr-1 font-sans">EN:</span>
              {{ productDisplay.docsUrl["en-US"] }}
            </a>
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
        <AppSettingRow :title="t('admin.productDetail.lateCommitWindow')">
          <UBadge color="neutral" variant="subtle" size="sm">
            {{ formatDuration(product.lateCommitWindowSec) }}
          </UBadge>
        </AppSettingRow>
        <USeparator />
        <AppSettingRow :title="t('admin.productDetail.defaultPlan')">
          <UBadge
            v-if="resolvedDefaultPlanLabel"
            color="primary"
            variant="subtle"
            size="sm"
          >
            {{ resolvedDefaultPlanLabel }}
          </UBadge>
          <span v-else class="text-sm text-muted">
            {{ t("admin.productDetail.display.notSet") }}
          </span>
        </AppSettingRow>
        <USeparator />
        <AppSettingRow :title="t('admin.productDetail.debtPolicy')">
          <UBadge
            :color="
              parsedProductSettings.debtPolicy === 'forgive_on_renewal'
                ? 'warning'
                : 'neutral'
            "
            variant="subtle"
            size="sm"
          >
            {{
              parsedProductSettings.debtPolicy === "forgive_on_renewal"
                ? t("admin.productDetail.debtPolicyOptions.forgive_on_renewal")
                : t("admin.productDetail.debtPolicyOptions.carry_over")
            }}
          </UBadge>
        </AppSettingRow>
        <USeparator />
        <AppSettingRow :title="t('admin.productDetail.welcomeGrant')">
          <div
            v-if="parsedProductSettings.welcomeGrant"
            class="flex items-center gap-2"
          >
            <UBadge color="success" variant="subtle" size="sm">
              {{
                formatCredits(
                  parsedProductSettings.welcomeGrant.creditsMilli,
                  locale,
                )
              }}
            </UBadge>
            <UBadge color="neutral" variant="subtle" size="sm">
              {{
                parsedProductSettings.welcomeGrant.validityDays
                  ? t("admin.productDetail.welcomeGrantDays", {
                      days: parsedProductSettings.welcomeGrant.validityDays,
                    })
                  : t("admin.productDetail.welcomeGrantPermanent")
              }}
            </UBadge>
          </div>
          <span v-else class="text-sm text-muted">
            {{ t("admin.productDetail.display.notSet") }}
          </span>
        </AppSettingRow>
        <template v-if="hasJsonContent(parsedProductSettings.extraSettings)">
          <USeparator />
          <AppSettingRow
            :title="t('admin.productDetail.customSettings')"
            align="start"
          >
            <div class="max-w-xl w-full">
              <pre
                class="rounded-lg bg-muted/40 p-3 text-xs font-mono overflow-x-auto text-default"
                >{{
                  JSON.stringify(parsedProductSettings.extraSettings, null, 2)
                }}</pre>
            </div>
          </AppSettingRow>
        </template>
      </AppSection>

      <AdminDataTable
        section="rates"
        :rows="productRates"
        :hide-columns="['id', 'productId']"
        :default-values="{ productId: product.id, version: nextRateVersion }"
        :locked-fields="['productId', 'version']"
        :scope="productModalScope"
      />

      <!-- Modals -->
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
              <template #label="{ label }">
                <span class="inline-flex items-center gap-1.5">
                  {{ label }}
                  <CommonInfoTooltip
                    :text="t('admin.productDetail.lateCommitWindowHint')"
                    wide
                  />
                </span>
              </template>
              <AppNumberInput
                v-model="editLateCommitWindowSec"
                :min="0"
                :step="60"
                required
              />
            </UFormField>
            <USeparator />
            <UFormField :label="t('admin.productDetail.defaultPlan')">
              <template #label="{ label }">
                <span class="inline-flex items-center gap-1.5">
                  {{ label }}
                  <CommonInfoTooltip
                    :text="t('admin.productDetail.defaultPlanHint')"
                    wide
                  />
                </span>
              </template>
              <USelect
                v-model="editDefaultPlanId"
                :items="defaultPlanOptionItems"
                class="w-full"
              />
            </UFormField>
            <USeparator />
            <UFormField :label="t('admin.productDetail.debtPolicy')">
              <template #label="{ label }">
                <span class="inline-flex items-center gap-1.5">
                  {{ label }}
                  <CommonInfoTooltip
                    :text="
                      [
                        t('admin.productDetail.debtPolicyHint'),
                        editDebtPolicy === 'forgive_on_renewal'
                          ? t(
                              'admin.productDetail.debtPolicyOptionHints.forgive_on_renewal',
                            )
                          : t(
                              'admin.productDetail.debtPolicyOptionHints.carry_over',
                            ),
                      ].join('\n\n')
                    "
                    wide
                  />
                </span>
              </template>
              <USelect
                v-model="editDebtPolicy"
                :items="debtPolicyOptionItems"
                class="w-full"
              />
            </UFormField>
            <USeparator />
            <div class="space-y-3">
              <div class="flex items-center justify-between gap-2">
                <div
                  class="inline-flex items-center gap-1.5 text-sm font-medium text-highlighted"
                >
                  {{ t("admin.productDetail.welcomeGrant") }}
                  <CommonInfoTooltip
                    :text="t('admin.productDetail.welcomeGrantHint')"
                    wide
                  />
                </div>
                <USwitch
                  v-model="editWelcomeGrantEnabled"
                  :aria-label="t('admin.productDetail.welcomeGrantEnabled')"
                />
              </div>
              <div
                v-if="editWelcomeGrantEnabled"
                class="grid gap-3 sm:grid-cols-2 rounded-lg border border-default p-3 bg-muted/15"
              >
                <UFormField
                  :label="t('admin.productDetail.welcomeGrantCredits')"
                  required
                >
                  <template #label="{ label }">
                    <span class="inline-flex items-center gap-1.5">
                      {{ label }}
                      <CommonInfoTooltip
                        :text="t('admin.productDetail.welcomeGrantCreditsHint')"
                        wide
                      />
                    </span>
                  </template>
                  <UInput
                    v-model="editWelcomeGrantCredits"
                    type="text"
                    inputmode="decimal"
                    placeholder="100"
                    class="w-full"
                  />
                </UFormField>
                <UFormField
                  :label="t('admin.productDetail.welcomeGrantValidityDays')"
                >
                  <template #label="{ label }">
                    <span class="inline-flex items-center gap-1.5">
                      {{ label }}
                      <CommonInfoTooltip
                        :text="
                          t('admin.productDetail.welcomeGrantValidityDaysHint')
                        "
                        wide
                      />
                    </span>
                  </template>
                  <AppNumberInput
                    v-model="editWelcomeGrantValidityDays"
                    :min="1"
                    :step="1"
                  />
                </UFormField>
              </div>
            </div>
            <USeparator />
            <div class="space-y-2">
              <UButton
                color="neutral"
                variant="ghost"
                size="xs"
                :icon="
                  showExtraSettingsEditor
                    ? 'i-lucide-chevron-down'
                    : 'i-lucide-chevron-right'
                "
                @click="showExtraSettingsEditor = !showExtraSettingsEditor"
              >
                {{ t("admin.productDetail.customSettingsToggle") }}
              </UButton>
              <UFormField v-if="showExtraSettingsEditor">
                <AppJsonTextarea
                  v-model="editExtraSettingsJson"
                  :template="{}"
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
            <UFormField :label="t('admin.productDetail.display.iconUrl')">
              <template #label="{ label }">
                <span class="inline-flex items-center gap-1.5">
                  {{ label }}
                  <CommonInfoTooltip
                    :text="t('admin.productDetail.display.iconUrlHint')"
                    wide
                  />
                </span>
              </template>
              <UInput
                v-model="editDisplayIconUrl"
                type="url"
                placeholder="https://example.com/icon.png"
                class="w-full"
              />
            </UFormField>
            <USeparator />
            <UTabs
              v-model="editDisplayLocale"
              :items="editDisplayLocaleItems"
              :content="false"
              size="sm"
            />
            <div v-if="editDisplayLocale === 'ru'" class="space-y-4">
              <UFormField :label="t('admin.productDetail.display.publicTitle')">
                <template #label="{ label }">
                  <span class="inline-flex items-center gap-1.5">
                    {{ label }}
                    <CommonInfoTooltip
                      :text="t('admin.productDetail.display.publicTitleHint')"
                      wide
                    />
                  </span>
                </template>
                <UInput v-model="editDisplayTitleRu" class="w-full" />
              </UFormField>
              <UFormField
                :label="t('admin.productDetail.display.shortDescription')"
              >
                <template #label="{ label }">
                  <span class="inline-flex items-center gap-1.5">
                    {{ label }}
                    <CommonInfoTooltip
                      :text="
                        t('admin.productDetail.display.shortDescriptionHint')
                      "
                      wide
                    />
                  </span>
                </template>
                <UTextarea
                  v-model="editDisplayDescRu"
                  :rows="2"
                  class="w-full"
                />
              </UFormField>
              <UFormField :label="t('admin.productDetail.display.docsUrl')">
                <template #label="{ label }">
                  <span class="inline-flex items-center gap-1.5">
                    {{ label }}
                    <CommonInfoTooltip
                      :text="t('admin.productDetail.display.docsUrlHint')"
                      wide
                    />
                  </span>
                </template>
                <UInput
                  v-model="editDisplayDocsUrlRu"
                  type="url"
                  placeholder="https://docs.example.com/ru"
                  class="w-full"
                />
              </UFormField>
            </div>
            <div v-else class="space-y-4">
              <UFormField :label="t('admin.productDetail.display.publicTitle')">
                <template #label="{ label }">
                  <span class="inline-flex items-center gap-1.5">
                    {{ label }}
                    <CommonInfoTooltip
                      :text="t('admin.productDetail.display.publicTitleHint')"
                      wide
                    />
                  </span>
                </template>
                <UInput v-model="editDisplayTitleEn" class="w-full" />
              </UFormField>
              <UFormField
                :label="t('admin.productDetail.display.shortDescription')"
              >
                <template #label="{ label }">
                  <span class="inline-flex items-center gap-1.5">
                    {{ label }}
                    <CommonInfoTooltip
                      :text="
                        t('admin.productDetail.display.shortDescriptionHint')
                      "
                      wide
                    />
                  </span>
                </template>
                <UTextarea
                  v-model="editDisplayDescEn"
                  :rows="2"
                  class="w-full"
                />
              </UFormField>
              <UFormField :label="t('admin.productDetail.display.docsUrl')">
                <template #label="{ label }">
                  <span class="inline-flex items-center gap-1.5">
                    {{ label }}
                    <CommonInfoTooltip
                      :text="t('admin.productDetail.display.docsUrlHint')"
                      wide
                    />
                  </span>
                </template>
                <UInput
                  v-model="editDisplayDocsUrlEn"
                  type="url"
                  placeholder="https://docs.example.com/en"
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
    </template>
  </div>
</template>
