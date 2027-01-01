<script setup lang="ts">
definePageMeta({ layout: "admin" });

type Visibility = "public" | "unlisted" | "archived";
type DisplayLocale = "ru" | "en-US";

interface LocalizedText {
  ru?: string;
  "en-US"?: string;
}

interface CreditPackRow {
  id: string;
  productId: string;
  code: string;
  creditsMilli: string | number;
  validityDays: number;
  visibility: Visibility;
  display?: Record<string, unknown>;
}

const { t, locale } = useI18n();
const admin = useAdminStore();
const { product, productCreditPacks } = useAdminProduct();

useHead({
  title: () =>
    product.value
      ? `${product.value.name} · ${t("admin.nav.product.creditPacks")}`
      : t("admin.nav.product.creditPacks"),
});

const packs = computed(
  () => productCreditPacks.value as unknown as CreditPackRow[],
);

const visibilityOptions = computed<Array<{ label: string; value: Visibility }>>(
  () => [
    { label: t("admin.enums.visibility.public"), value: "public" },
    { label: t("admin.enums.visibility.unlisted"), value: "unlisted" },
    { label: t("admin.enums.visibility.archived"), value: "archived" },
  ],
);

const displayLocaleItems = [
  { label: "Русский (ru)", value: "ru" },
  { label: "English (en-US)", value: "en-US" },
];

function visibilityColor(v: string): "success" | "warning" | "neutral" {
  if (v === "public") return "success";
  if (v === "unlisted") return "warning";
  return "neutral";
}

function visibilityLabel(v: string): string {
  if (v === "public") return t("admin.enums.visibility.public");
  if (v === "unlisted") return t("admin.enums.visibility.unlisted");
  if (v === "archived") return t("admin.enums.visibility.archived");
  return v;
}

function readLocalizedField(
  display: Record<string, unknown> | undefined,
  key: string,
): LocalizedText {
  if (!display || typeof display !== "object") return {};
  const raw = display[key];
  if (typeof raw === "string") {
    return { ru: raw, "en-US": raw };
  }
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    return {
      ru: typeof obj.ru === "string" ? obj.ru : undefined,
      "en-US": typeof obj["en-US"] === "string" ? obj["en-US"] : undefined,
    };
  }
  return {};
}

function getPackTitle(pack: CreditPackRow): string | null {
  const loc = locale.value === "ru" ? "ru" : "en-US";
  const map = readLocalizedField(pack.display, "title");
  return map[loc] || map.ru || map["en-US"] || null;
}

function getPackBadge(pack: CreditPackRow): string | null {
  const loc = locale.value === "ru" ? "ru" : "en-US";
  const map = readLocalizedField(pack.display, "badge");
  return map[loc] || map.ru || map["en-US"] || null;
}

// Create / Edit modal state
const isModalOpen = ref(false);
const editingPack = ref<CreditPackRow | null>(null);
const displayLocale = ref<DisplayLocale>("ru");
const formCode = ref("");
const formCredits = ref<string>("");
const formValidityDays = ref<number>(365);
const formVisibility = ref<Visibility>("public");
const formTitleRu = ref("");
const formTitleEn = ref("");
const formDescRu = ref("");
const formDescEn = ref("");
const formBadgeRu = ref("");
const formBadgeEn = ref("");
const formError = ref("");
const isSaving = ref(false);
const initialFormSnapshot = ref("");

function currentFormSnapshot(): string {
  return JSON.stringify({
    code: formCode.value,
    credits: formCredits.value,
    validityDays: formValidityDays.value,
    visibility: formVisibility.value,
    titleRu: formTitleRu.value,
    titleEn: formTitleEn.value,
    descRu: formDescRu.value,
    descEn: formDescEn.value,
    badgeRu: formBadgeRu.value,
    badgeEn: formBadgeEn.value,
  });
}

const isDirty = computed(
  () =>
    isModalOpen.value && currentFormSnapshot() !== initialFormSnapshot.value,
);

function openCreateModal() {
  editingPack.value = null;
  displayLocale.value = locale.value === "ru" ? "ru" : "en-US";
  formCode.value = "";
  formCredits.value = "1000";
  formValidityDays.value = 365;
  formVisibility.value = "public";
  formTitleRu.value = "";
  formTitleEn.value = "";
  formDescRu.value = "";
  formDescEn.value = "";
  formBadgeRu.value = "";
  formBadgeEn.value = "";
  formError.value = "";
  initialFormSnapshot.value = currentFormSnapshot();
  isModalOpen.value = true;
}

function openEditModal(pack: CreditPackRow) {
  editingPack.value = pack;
  displayLocale.value = locale.value === "ru" ? "ru" : "en-US";
  formCode.value = pack.code;
  const creditsNum = Number(pack.creditsMilli ?? 0) / 1000;
  formCredits.value = Number.isFinite(creditsNum) ? String(creditsNum) : "0";
  formValidityDays.value = Number(pack.validityDays ?? 365);
  formVisibility.value = pack.visibility ?? "public";

  const titleMap = readLocalizedField(pack.display, "title");
  const descMap = readLocalizedField(pack.display, "description");
  const badgeMap = readLocalizedField(pack.display, "badge");

  formTitleRu.value = titleMap.ru ?? "";
  formTitleEn.value = titleMap["en-US"] ?? "";
  formDescRu.value = descMap.ru ?? "";
  formDescEn.value = descMap["en-US"] ?? "";
  formBadgeRu.value = badgeMap.ru ?? "";
  formBadgeEn.value = badgeMap["en-US"] ?? "";
  formError.value = "";
  initialFormSnapshot.value = currentFormSnapshot();
  isModalOpen.value = true;
}

function buildDisplayObject(): Record<string, unknown> {
  const base: Record<string, unknown> =
    editingPack.value?.display &&
    typeof editingPack.value.display === "object" &&
    !Array.isArray(editingPack.value.display)
      ? { ...editingPack.value.display }
      : {};

  delete base.title;
  delete base.description;
  delete base.badge;

  const titleMap: Record<string, string> = {};
  if (formTitleRu.value.trim()) titleMap.ru = formTitleRu.value.trim();
  if (formTitleEn.value.trim()) titleMap["en-US"] = formTitleEn.value.trim();
  if (Object.keys(titleMap).length > 0) base.title = titleMap;

  const descMap: Record<string, string> = {};
  if (formDescRu.value.trim()) descMap.ru = formDescRu.value.trim();
  if (formDescEn.value.trim()) descMap["en-US"] = formDescEn.value.trim();
  if (Object.keys(descMap).length > 0) base.description = descMap;

  const badgeMap: Record<string, string> = {};
  if (formBadgeRu.value.trim()) badgeMap.ru = formBadgeRu.value.trim();
  if (formBadgeEn.value.trim()) badgeMap["en-US"] = formBadgeEn.value.trim();
  if (Object.keys(badgeMap).length > 0) base.badge = badgeMap;

  return base;
}

function parseCreditsToMilli(raw: string): string | null {
  const normalized = raw.trim().replace(",", ".");
  if (!normalized || !/^\d+(\.\d{1,3})?$/.test(normalized)) {
    return null;
  }
  const num = Number(normalized);
  if (!Number.isFinite(num) || num <= 0) {
    return null;
  }
  const milli = Math.round(num * 1000);
  if (!Number.isSafeInteger(milli) || milli < 1) {
    return null;
  }
  return String(milli);
}

async function submitForm() {
  if (!product.value?.id) return;
  formError.value = "";

  const code = formCode.value.trim();
  if (!editingPack.value && !code) {
    formError.value = t("admin.productDetail.creditPacks.codeInvalid");
    return;
  }

  const creditsMilli = parseCreditsToMilli(formCredits.value);
  if (!creditsMilli) {
    formError.value = t("admin.productDetail.creditPacks.creditsInvalid");
    return;
  }

  const validityDays = Number(formValidityDays.value);
  if (!Number.isInteger(validityDays) || validityDays < 1) {
    formError.value = t("admin.productDetail.creditPacks.validityInvalid");
    return;
  }

  const display = buildDisplayObject();

  isSaving.value = true;
  try {
    let ok = false;
    if (editingPack.value) {
      ok = await admin.updateEntity(
        "creditPack",
        editingPack.value.id,
        ["creditsMilli", "validityDays", "visibility", "display"],
        {
          creditsMilli,
          validityDays,
          visibility: formVisibility.value,
          display,
        },
      );
    } else {
      ok = await admin.executeAction(
        "creditPack",
        [
          "productId",
          "code",
          "creditsMilli",
          "validityDays",
          "visibility",
          "display",
        ],
        {
          productId: product.value.id,
          code,
          creditsMilli,
          validityDays,
          visibility: formVisibility.value,
          display,
        },
      );
    }
    if (ok) {
      isModalOpen.value = false;
    } else if (admin.error) {
      formError.value = t(admin.error);
    }
  } finally {
    isSaving.value = false;
  }
}

// Delete modal state
const deletingPack = ref<CreditPackRow | null>(null);
const isDeleteModalOpen = ref(false);
const isDeleting = ref(false);

function openDeleteModal(pack: CreditPackRow) {
  deletingPack.value = pack;
  isDeleteModalOpen.value = true;
}

async function confirmDelete() {
  if (!deletingPack.value) return;
  isDeleting.value = true;
  try {
    const ok = await admin.deleteEntity("creditPack", deletingPack.value.id);
    if (ok) {
      isDeleteModalOpen.value = false;
      isModalOpen.value = false;
      deletingPack.value = null;
      editingPack.value = null;
    }
  } finally {
    isDeleting.value = false;
  }
}
</script>

<template>
  <div class="space-y-6">
    <AppPageHeader :title="t('admin.nav.product.creditPacks')">
      <template #actions>
        <UButton v-if="product" icon="i-lucide-plus" @click="openCreateModal">
          {{ t("admin.productDetail.creditPacks.add") }}
        </UButton>
      </template>
    </AppPageHeader>

    <template v-if="product">
      <div
        v-if="packs.length === 0"
        class="rounded-xl border border-default bg-elevated/30 px-6 py-12 text-center"
      >
        <UIcon name="i-lucide-package" class="mx-auto size-8 text-muted" />
        <p class="mt-3 text-sm font-medium text-highlighted">
          {{ t("admin.productDetail.creditPacks.emptyTitle") }}
        </p>
        <p class="mt-1 text-xs text-muted">
          {{ t("admin.productDetail.creditPacks.emptyDescription") }}
        </p>
        <UButton
          class="mt-4"
          size="sm"
          icon="i-lucide-plus"
          @click="openCreateModal"
        >
          {{ t("admin.productDetail.creditPacks.add") }}
        </UButton>
      </div>

      <div
        v-else
        class="overflow-x-auto rounded-xl border border-default bg-default"
      >
        <table class="w-full text-left text-sm">
          <thead
            class="border-b border-default bg-elevated/40 text-xs text-muted"
          >
            <tr>
              <th class="px-4 py-3 font-medium">
                {{ t("admin.fields.code") }}
              </th>
              <th class="px-4 py-3 font-medium">
                {{ t("admin.productDetail.creditPacks.displaySection") }}
              </th>
              <th class="px-4 py-3 text-right font-medium">
                {{ t("admin.productDetail.creditPacks.credits") }}
              </th>
              <th class="px-4 py-3 text-right font-medium">
                {{ t("admin.fields.validityDays") }}
              </th>
              <th class="px-4 py-3 font-medium">
                {{ t("admin.fields.visibility") }}
              </th>
              <th class="w-px px-4 py-3 text-right whitespace-nowrap" />
            </tr>
          </thead>
          <tbody class="divide-y divide-default">
            <tr
              v-for="pack in packs"
              :key="pack.id"
              class="transition-colors hover:bg-elevated/40"
            >
              <td class="px-4 py-3 font-mono text-xs text-highlighted">
                <div class="inline-flex items-center gap-1">
                  <span class="font-mono text-xs font-medium">
                    {{ pack.code }}
                  </span>
                  <AppCopyValue :value="pack.code" icon-only />
                </div>
              </td>
              <td class="px-4 py-3">
                <div class="flex flex-wrap items-center gap-2">
                  <span
                    v-if="getPackTitle(pack)"
                    class="font-medium text-highlighted"
                  >
                    {{ getPackTitle(pack) }}
                  </span>
                  <span v-else class="text-xs text-muted">
                    {{ t("admin.productDetail.display.notSet") }}
                  </span>
                  <UBadge
                    v-if="getPackBadge(pack)"
                    color="primary"
                    variant="subtle"
                    size="xs"
                  >
                    {{ getPackBadge(pack) }}
                  </UBadge>
                </div>
              </td>
              <td class="px-4 py-3 text-right font-mono tabular-nums">
                <AppCredits :milli="String(pack.creditsMilli ?? 0)" />
              </td>
              <td class="px-4 py-3 text-right tabular-nums text-muted">
                {{ pack.validityDays }}
                {{ t("admin.productDetail.duration.days") }}
              </td>
              <td class="px-4 py-3">
                <UBadge
                  :color="visibilityColor(pack.visibility)"
                  variant="subtle"
                  size="sm"
                >
                  {{ visibilityLabel(pack.visibility) }}
                </UBadge>
              </td>
              <td class="px-4 py-3 text-right whitespace-nowrap">
                <UButton
                  color="neutral"
                  variant="ghost"
                  size="xs"
                  icon="i-lucide-pencil"
                  :title="t('common.edit')"
                  @click="openEditModal(pack)"
                />
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <!-- Create / Edit Modal -->
    <UModal
      v-model:open="isModalOpen"
      :dismissible="!isDirty"
      :title="
        editingPack
          ? t('admin.productDetail.creditPacks.editTitle', {
              code: editingPack.code,
            })
          : t('admin.productDetail.creditPacks.createTitle')
      "
    >
      <template #body>
        <form
          id="credit-pack-form"
          class="space-y-4"
          @submit.prevent="submitForm"
        >
          <UAlert
            v-if="formError"
            color="error"
            variant="subtle"
            :title="formError"
          />

          <div
            v-if="editingPack"
            class="flex items-center justify-between gap-2 rounded-lg border border-default bg-elevated/40 px-3 py-2 text-xs text-muted"
          >
            <span class="truncate font-mono">{{ editingPack.id }}</span>
            <UBadge color="neutral" variant="subtle" size="xs">
              {{ editingPack.code }}
            </UBadge>
          </div>

          <UFormField v-else :label="t('admin.fields.code')" required>
            <UInput
              v-model="formCode"
              class="w-full font-mono"
              placeholder="pack-1000"
            />
          </UFormField>

          <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <UFormField
              :label="t('admin.productDetail.creditPacks.credits')"
              required
            >
              <template #label="{ label }">
                <span class="inline-flex items-center gap-1.5">
                  {{ label }}
                  <CommonInfoTooltip
                    :text="t('admin.productDetail.creditPacks.creditsHint')"
                    wide
                  />
                </span>
              </template>
              <UInput
                v-model="formCredits"
                type="text"
                inputmode="decimal"
                class="w-full font-mono"
                placeholder="1000"
              />
            </UFormField>

            <UFormField :label="t('admin.fields.validityDays')" required>
              <UInputNumber
                v-model="formValidityDays"
                :min="1"
                :step="1"
                class="w-full"
              />
            </UFormField>
          </div>

          <UFormField :label="t('admin.fields.visibility')">
            <UFieldGroup
              role="group"
              :aria-label="t('admin.fields.visibility')"
            >
              <UButton
                v-for="option in visibilityOptions"
                :key="option.value"
                type="button"
                :label="option.label"
                :color="formVisibility === option.value ? 'primary' : 'neutral'"
                :variant="formVisibility === option.value ? 'solid' : 'outline'"
                :aria-pressed="formVisibility === option.value"
                @click="formVisibility = option.value"
              />
            </UFieldGroup>
          </UFormField>

          <div class="space-y-3 border-t border-default pt-4">
            <div class="flex items-center justify-between gap-2">
              <span class="text-sm font-medium text-highlighted">
                {{ t("admin.productDetail.creditPacks.displaySection") }}
              </span>
              <UTabs
                v-model="displayLocale"
                :items="displayLocaleItems"
                :content="false"
                size="xs"
              />
            </div>

            <template v-if="displayLocale === 'ru'">
              <UFormField
                :label="t('admin.productDetail.creditPacks.displayTitle')"
              >
                <UInput v-model="formTitleRu" class="w-full" />
              </UFormField>
              <UFormField
                :label="t('admin.productDetail.creditPacks.displayDescription')"
              >
                <UTextarea v-model="formDescRu" :rows="2" class="w-full" />
              </UFormField>
              <UFormField
                :label="t('admin.productDetail.creditPacks.displayBadge')"
              >
                <UInput
                  v-model="formBadgeRu"
                  class="w-full"
                  :placeholder="
                    t('admin.productDetail.creditPacks.displayBadgePlaceholder')
                  "
                />
              </UFormField>
            </template>

            <template v-else>
              <UFormField
                :label="t('admin.productDetail.creditPacks.displayTitle')"
              >
                <UInput v-model="formTitleEn" class="w-full" />
              </UFormField>
              <UFormField
                :label="t('admin.productDetail.creditPacks.displayDescription')"
              >
                <UTextarea v-model="formDescEn" :rows="2" class="w-full" />
              </UFormField>
              <UFormField
                :label="t('admin.productDetail.creditPacks.displayBadge')"
              >
                <UInput
                  v-model="formBadgeEn"
                  class="w-full"
                  :placeholder="
                    t('admin.productDetail.creditPacks.displayBadgePlaceholder')
                  "
                />
              </UFormField>
            </template>
          </div>
        </form>
      </template>

      <template #footer>
        <div
          class="flex w-full items-center gap-2"
          :class="editingPack ? 'justify-between' : 'justify-end'"
        >
          <UButton
            v-if="editingPack"
            color="error"
            variant="ghost"
            icon="i-lucide-trash-2"
            @click="openDeleteModal(editingPack)"
          >
            {{ t("common.delete") }}
          </UButton>
          <div class="flex items-center gap-2">
            <UButton
              color="neutral"
              variant="ghost"
              @click="isModalOpen = false"
            >
              {{ t("common.cancel") }}
            </UButton>
            <UButton type="submit" form="credit-pack-form" :loading="isSaving">
              {{ t("common.save") }}
            </UButton>
          </div>
        </div>
      </template>
    </UModal>

    <!-- Delete Confirmation Modal -->
    <UModal
      v-model:open="isDeleteModalOpen"
      :title="t('admin.productDetail.creditPacks.deleteTitle')"
    >
      <template #body>
        <p class="text-sm text-default">
          {{
            t("admin.productDetail.creditPacks.deleteConfirm", {
              code: deletingPack?.code ?? "",
            })
          }}
        </p>
      </template>

      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton
            color="neutral"
            variant="ghost"
            @click="isDeleteModalOpen = false"
          >
            {{ t("common.cancel") }}
          </UButton>
          <UButton color="error" :loading="isDeleting" @click="confirmDelete">
            {{ t("common.delete") }}
          </UButton>
        </div>
      </template>
    </UModal>
  </div>
</template>
