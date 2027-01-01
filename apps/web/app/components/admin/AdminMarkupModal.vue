<script setup lang="ts">
import {
  creditsToMilliString,
  milliToCreditsInput,
  tiersApiToFormRows,
  tiersFormRowsToApi,
  type MarkupTierErrorCode,
  type MarkupTierFormRow,
} from "~/utils/markup-helpers";

function tierErrorMessage(code: MarkupTierErrorCode): string {
  switch (code) {
    case "emptyTiers":
      return t("admin.productDetail.aiEconomy.markupModal.errors.emptyTiers");
    case "invalidCost":
      return t("admin.productDetail.aiEconomy.markupModal.errors.invalidCost");
    case "firstTierMustBeZero":
      return t(
        "admin.productDetail.aiEconomy.markupModal.errors.firstTierMustBeZero",
      );
    case "thresholdsMustAscend":
      return t(
        "admin.productDetail.aiEconomy.markupModal.errors.thresholdsMustAscend",
      );
    case "invalidMultiplier":
      return t(
        "admin.productDetail.aiEconomy.markupModal.errors.invalidMultiplier",
      );
  }
}

const props = defineProps<{
  productId: string;
  nextVersion: number;
  editMarkup?: Record<string, any> | null;
  cloneFrom?: Record<string, any> | null;
}>();

const emit = defineEmits<{
  (e: "success"): void;
}>();

const isOpen = defineModel<boolean>("open", { default: false });
const { t } = useI18n();
const admin = useAdminStore();

const isSubmitting = ref(false);
const formError = ref("");

function toLocalDateTimeInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function getDefaultEffectiveFrom(): string {
  return toLocalDateTimeInput(new Date(Date.now() + 24 * 60 * 60 * 1000));
}

const isEditMode = computed(() => Boolean(props.editMarkup?.id));
const version = computed(() =>
  isEditMode.value ? Number(props.editMarkup?.version ?? 1) : props.nextVersion,
);

const modalTitle = computed(() => {
  if (isEditMode.value) {
    return t("admin.productDetail.aiEconomy.markupModal.editTitle", {
      version: version.value,
    });
  }
  if (props.cloneFrom) {
    return t("admin.productDetail.aiEconomy.markupModal.cloneTitle", {
      sourceVersion: Number(props.cloneFrom.version ?? 1),
      version: version.value,
    });
  }
  return t("admin.productDetail.aiEconomy.markupModal.createTitle", {
    version: version.value,
  });
});

const tierRows = ref<MarkupTierFormRow[]>([
  { fromCostUsd: "0", multiplier: "1.5" },
]);
const minChargeCredits = ref("0");
const effectiveFrom = ref(getDefaultEffectiveFrom());
const publishImmediately = ref(false);

watch(publishImmediately, (enabled) => {
  if (enabled && !isEditMode.value) {
    effectiveFrom.value = toLocalDateTimeInput(new Date());
  }
});

watch(
  () => [isOpen.value, props.editMarkup, props.cloneFrom] as const,
  ([open]) => {
    if (!open) return;
    formError.value = "";
    publishImmediately.value = false;
    const source = props.editMarkup ?? props.cloneFrom;
    if (source) {
      tierRows.value = tiersApiToFormRows(source.tiers);
      minChargeCredits.value = milliToCreditsInput(
        source.minChargeMilli as string | number | null | undefined,
      );
      effectiveFrom.value =
        isEditMode.value && source.effectiveFrom
          ? toLocalDateTimeInput(new Date(String(source.effectiveFrom)))
          : getDefaultEffectiveFrom();
    } else {
      tierRows.value = [{ fromCostUsd: "0", multiplier: "1.5" }];
      minChargeCredits.value = "0";
      effectiveFrom.value = getDefaultEffectiveFrom();
    }
  },
);

function getMarkupPercentLabel(multiplierRaw: string): string | null {
  const normalized = String(multiplierRaw).trim().replace(",", ".");
  if (!normalized || !/^[0-9]+(?:\.[0-9]+)?$/.test(normalized)) return null;
  const mult = Number(normalized);
  if (!Number.isFinite(mult) || mult < 1) return null;
  const pct = Math.round((mult - 1) * 1000) / 10;
  return `+${pct}%`;
}

function addTierRow() {
  const last = tierRows.value[tierRows.value.length - 1];
  const lastUsd = Number(String(last?.fromCostUsd ?? "0").replace(",", "."));
  const nextUsd =
    Number.isFinite(lastUsd) && lastUsd > 0
      ? Number((lastUsd * 2).toFixed(6)).toString()
      : "0.05";
  const lastMult = Number(String(last?.multiplier ?? "1.5").replace(",", "."));
  const nextMult =
    Number.isFinite(lastMult) && lastMult > 1.15
      ? Number((lastMult - 0.15).toFixed(2)).toString()
      : "1";
  tierRows.value.push({ fromCostUsd: nextUsd, multiplier: nextMult });
}

function removeTierRow(index: number) {
  if (index <= 0 || tierRows.value.length <= 1) return;
  tierRows.value.splice(index, 1);
}

async function onSubmit() {
  formError.value = "";
  const { tiers, errorCode } = tiersFormRowsToApi(tierRows.value);
  if (errorCode || !tiers) {
    formError.value = tierErrorMessage(errorCode ?? "invalidMultiplier");
    return;
  }

  const minChargeMilli = creditsToMilliString(minChargeCredits.value);
  if (minChargeMilli === null) {
    formError.value = t(
      "admin.productDetail.aiEconomy.markupModal.errors.invalidMinCharge",
    );
    return;
  }

  if (!effectiveFrom.value) {
    formError.value = t(
      "admin.productDetail.aiEconomy.markupModal.errors.invalidEffectiveFrom",
    );
    return;
  }
  const effectiveDate = new Date(effectiveFrom.value);
  if (Number.isNaN(effectiveDate.getTime())) {
    formError.value = t(
      "admin.productDetail.aiEconomy.markupModal.errors.invalidEffectiveFrom",
    );
    return;
  }
  const effectiveFromIso = effectiveDate.toISOString();

  isSubmitting.value = true;
  try {
    if (isEditMode.value && props.editMarkup?.id) {
      const ok = await admin.updateEntity(
        "markup",
        String(props.editMarkup.id),
        ["tiers", "minChargeMilli", "effectiveFrom"],
        {
          tiers,
          minChargeMilli,
          effectiveFrom: effectiveFromIso,
        },
      );
      if (!ok) {
        formError.value = admin.error ? t(admin.error) : t("admin.failed");
        return;
      }
      isOpen.value = false;
      emit("success");
      return;
    }

    const ok = await admin.executeAction(
      "markup",
      ["productId", "version", "tiers", "minChargeMilli", "effectiveFrom"],
      {
        productId: props.productId,
        version: version.value,
        tiers,
        minChargeMilli,
        effectiveFrom: effectiveFromIso,
      },
    );
    if (!ok) {
      formError.value = admin.error ? t(admin.error) : t("admin.failed");
      return;
    }

    if (publishImmediately.value) {
      const markups = (admin.catalog.markups ?? []) as Array<
        Record<string, any>
      >;
      const created = markups.find(
        (m) =>
          m.productId === props.productId &&
          Number(m.version) === Number(version.value),
      );
      if (created?.id) {
        const published = await admin.executeAction(
          "publish",
          ["target", "id", "effectiveFrom"],
          {
            target: "markup",
            id: String(created.id),
            effectiveFrom: effectiveFromIso,
          },
        );
        if (!published) {
          formError.value = admin.error ? t(admin.error) : t("admin.failed");
          return;
        }
      }
    }

    isOpen.value = false;
    emit("success");
  } finally {
    isSubmitting.value = false;
  }
}
</script>

<template>
  <AppModal
    v-model:open="isOpen"
    :title="modalTitle"
    :ui="{ content: 'sm:max-w-xl' }"
  >
    <form class="space-y-4" @submit.prevent="onSubmit">
      <div class="flex items-center gap-2 text-xs text-muted">
        <span
          >{{ t("admin.productDetail.aiEconomy.markupModal.version") }}:</span
        >
        <UBadge color="neutral" variant="subtle" size="sm">
          v{{ version }}
        </UBadge>
      </div>

      <!-- Visual Tiers Editor -->
      <div class="space-y-2">
        <div class="flex items-center justify-between">
          <label class="text-sm font-medium text-default">
            {{ t("admin.productDetail.aiEconomy.markupModal.tiers") }}
          </label>
          <UButton
            type="button"
            color="neutral"
            variant="soft"
            size="xs"
            icon="i-lucide-plus"
            @click="addTierRow"
          >
            {{ t("admin.productDetail.aiEconomy.markupModal.addTier") }}
          </UButton>
        </div>

        <div class="space-y-2">
          <div
            v-for="(row, index) in tierRows"
            :key="index"
            class="grid grid-cols-[1fr_1fr_auto_auto] items-end gap-2 rounded-lg border border-default p-2.5 bg-muted/15"
          >
            <UFormField
              :label="
                t('admin.productDetail.aiEconomy.markupModal.fromCostUsd')
              "
              :required="!isEditMode && index > 0"
            >
              <UInput
                v-model="row.fromCostUsd"
                type="text"
                inputmode="decimal"
                :disabled="index === 0"
                class="w-full font-mono"
                placeholder="0.05"
              >
                <template #leading>
                  <span class="text-xs text-muted">$</span>
                </template>
              </UInput>
            </UFormField>

            <UFormField
              :label="t('admin.productDetail.aiEconomy.markupModal.multiplier')"
              :required="!isEditMode"
            >
              <UInput
                v-model="row.multiplier"
                type="text"
                inputmode="decimal"
                class="w-full font-mono"
                placeholder="1.5"
              >
                <template #leading>
                  <span class="text-xs text-muted">×</span>
                </template>
              </UInput>
            </UFormField>

            <div class="pb-1.5 min-w-14 text-center">
              <UBadge
                v-if="getMarkupPercentLabel(row.multiplier)"
                color="success"
                variant="subtle"
                size="sm"
              >
                {{ getMarkupPercentLabel(row.multiplier) }}
              </UBadge>
            </div>

            <div class="pb-1">
              <UButton
                v-if="index > 0"
                type="button"
                color="error"
                variant="ghost"
                size="xs"
                icon="i-lucide-trash-2"
                :aria-label="
                  t('admin.productDetail.aiEconomy.markupModal.removeTier')
                "
                @click="removeTierRow(index)"
              />
              <div v-else class="w-7" />
            </div>
          </div>
        </div>
      </div>

      <!-- Min Charge in Credits -->
      <UFormField
        :label="t('admin.productDetail.aiEconomy.markupModal.minChargeCredits')"
        :hint="t('admin.productDetail.aiEconomy.markupModal.minChargeHint')"
        :required="!isEditMode"
      >
        <UInput
          v-model="minChargeCredits"
          type="text"
          inputmode="decimal"
          class="w-full font-mono"
          placeholder="0"
        />
      </UFormField>

      <!-- Effective From -->
      <UFormField
        :label="t('admin.productDetail.aiEconomy.markupModal.effectiveFrom')"
        :required="!isEditMode"
      >
        <UInput v-model="effectiveFrom" type="datetime-local" class="w-full" />
      </UFormField>

      <!-- Publish immediately (create mode only) -->
      <UCheckbox
        v-if="!isEditMode"
        v-model="publishImmediately"
        :label="
          t('admin.productDetail.aiEconomy.markupModal.publishImmediately')
        "
      />

      <UAlert
        v-if="formError"
        color="error"
        variant="soft"
        :title="formError"
      />

      <div class="flex justify-end gap-2 pt-2">
        <UButton
          type="button"
          color="neutral"
          variant="ghost"
          @click="isOpen = false"
        >
          {{ t("common.cancel") }}
        </UButton>
        <UButton type="submit" color="primary" :loading="isSubmitting">
          {{ t("common.save") }}
        </UButton>
      </div>
    </form>
  </AppModal>
</template>
