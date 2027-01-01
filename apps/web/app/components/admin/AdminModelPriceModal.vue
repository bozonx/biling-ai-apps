<script setup lang="ts">
import {
  AI_METER_REGISTRY,
  getAiProviderCostMode,
  getAiProviderSpec,
  pricingSyncPriceItemSchema,
} from "@billing/contracts";
import { z } from "zod";
import {
  buildModelPriceItems,
  parseModelPriceItems,
  type ModelPriceItem,
} from "~/utils/model-helpers";

export interface EditableModelPriceVersion {
  id: string;
  version: number;
  effectiveFrom: string;
  items?: ModelPriceItem[];
}

const props = defineProps<{
  modelId: string;
  modelProvider?: string;
  modelKind?: string;
  nextVersion?: number;
  initialItems?: ModelPriceItem[];
  editVersion?: EditableModelPriceVersion | null;
}>();

const emit = defineEmits<{
  (e: "success"): void;
  (e: "delete"): void;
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

const isEditMode = computed(() => Boolean(props.editVersion));
const isProviderCostMode = computed(
  () =>
    Boolean(props.modelProvider) &&
    getAiProviderCostMode(props.modelProvider!) === "provider_cost",
);

const version = computed(
  () => props.editVersion?.version ?? props.nextVersion ?? 1,
);
const effectiveFrom = ref(getDefaultEffectiveFrom());
const publishImmediately = ref(false);
const tieredItems = ref("[]");
const billingIncrements = ref("{}");
const preservedBaseItems = ref<ModelPriceItem[]>([]);
const tieredItemsSchema = z.array(
  pricingSyncPriceItemSchema.refine((item) => Boolean(item.tier)),
);
const standardMeters = new Set([
  "input_tokens",
  "cached_input_tokens",
  "cache_write_tokens",
  "audio_input_tokens",
  "output_tokens",
  "reasoning_tokens",
  "audio_seconds",
  "characters",
]);

watch(publishImmediately, (enabled) => {
  if (enabled && !isEditMode.value) {
    effectiveFrom.value = toLocalDateTimeInput(new Date());
  }
});

const effectiveFromWarning = computed(() => {
  if (!effectiveFrom.value) return "";
  const selectedMs = new Date(effectiveFrom.value).getTime();
  if (Number.isNaN(selectedMs)) return "";
  const nowMs = Date.now();
  if (selectedMs < nowMs) {
    return t("admin.routes.warnings.effectiveFromPast");
  }
  if (selectedMs - nowMs < 5 * 60 * 1000) {
    return t("admin.routes.warnings.effectiveFromSoon");
  }
  return "";
});

// LLM Fields
const inputCostPer1M = ref<number | undefined>(undefined);
const cachedInputCostPer1M = ref<number | undefined>(undefined);
const cacheWriteCostPer1M = ref<number | undefined>(undefined);
const audioInputCostPer1M = ref<number | undefined>(undefined);
const outputCostPer1M = ref<number | undefined>(undefined);
const reasoningCostPer1M = ref<number | undefined>(undefined);

// Audio Fields
const audioCostPerMin = ref<number | undefined>(undefined);
const audioMinBillableSeconds = ref<number | undefined>(undefined);

// MT Fields
const charactersCostPer1M = ref<number | undefined>(undefined);

// Custom Meter Fields
const meterOptionsId = useId();
const meterOptions = computed(() =>
  Object.entries(AI_METER_REGISTRY)
    .filter(([, spec]) =>
      (spec.kinds as readonly string[]).some(
        (kind) => kind === props.modelKind,
      ),
    )
    .map(([meter]) => meter),
);
const customMeter = ref("");
const customCostPerUnit = ref<number | undefined>(undefined);
const customPer = ref<number>(1);

watch(
  () => [isOpen.value, props.editVersion] as const,
  ([open]) => {
    if (open) {
      formError.value = "";
      effectiveFrom.value = props.editVersion?.effectiveFrom
        ? toLocalDateTimeInput(new Date(props.editVersion.effectiveFrom))
        : getDefaultEffectiveFrom();
      publishImmediately.value = false;
      inputCostPer1M.value = undefined;
      cachedInputCostPer1M.value = undefined;
      cacheWriteCostPer1M.value = undefined;
      audioInputCostPer1M.value = undefined;
      outputCostPer1M.value = undefined;
      reasoningCostPer1M.value = undefined;
      audioCostPerMin.value = undefined;
      audioMinBillableSeconds.value = undefined;
      charactersCostPer1M.value = undefined;
      customMeter.value = "";
      customCostPerUnit.value = undefined;
      tieredItems.value = "[]";
      billingIncrements.value = "{}";
      preservedBaseItems.value = [];
      customPer.value = 1;

      const sourceItems = props.editVersion?.items ?? props.initialItems;
      if (sourceItems && sourceItems.length > 0) {
        const baseItems = sourceItems.filter((i) => !i.tier);
        billingIncrements.value = JSON.stringify(
          Object.fromEntries(
            baseItems
              .filter((item) => item.billingIncrement != null)
              .map((item) => [item.meter, String(item.billingIncrement)]),
          ),
          null,
          2,
        );
        tieredItems.value = JSON.stringify(
          sourceItems.filter((item) => item.tier).map(toPriceItemInput),
          null,
          2,
        );
        const parsed = parseModelPriceItems(baseItems);
        inputCostPer1M.value = parsed.inputPer1M;
        cachedInputCostPer1M.value = parsed.cachedInputPer1M;
        cacheWriteCostPer1M.value = parsed.cacheWritePer1M;
        audioInputCostPer1M.value = parsed.audioInputPer1M;
        outputCostPer1M.value = parsed.outputPer1M;
        reasoningCostPer1M.value = parsed.reasoningPer1M;
        audioCostPerMin.value = parsed.audioPerMin;
        audioMinBillableSeconds.value = parsed.audioMinBillableSeconds;
        charactersCostPer1M.value = parsed.charactersPer1M;

        const [customItem, ...remainingItems] = baseItems.filter(
          (item) => !standardMeters.has(item.meter),
        );
        preservedBaseItems.value = remainingItems.map(toPriceItemInput);
        if (customItem) {
          customMeter.value = customItem.meter;
          const nanos = Number(customItem.unitNanos);
          const per = Number(customItem.per) || 1;
          customPer.value = per > 0 ? per : 1;
          if (!Number.isNaN(nanos) && nanos >= 0) {
            customCostPerUnit.value = +(nanos / 1e9).toFixed(6);
          }
        }
        return;
      }

      // Smart defaults based on kind
      if (props.modelKind === "stt" && props.modelProvider === "google") {
        audioInputCostPer1M.value = 3.0;
        inputCostPer1M.value = 0.3;
        outputCostPer1M.value = 2.5;
      } else if (props.modelKind === "stt" || props.modelKind === "tts") {
        audioCostPerMin.value = 0.006;
        if (props.modelKind === "stt" && props.modelProvider === "groq") {
          audioMinBillableSeconds.value = Number(
            getAiProviderSpec(props.modelProvider)?.minimumAudioSeconds,
          );
        }
      } else if (props.modelKind === "image") {
        customMeter.value = "images";
        customCostPerUnit.value = 0.04;
      } else if (props.modelKind === "video") {
        customMeter.value = "video_seconds";
        customCostPerUnit.value = 0.05;
      } else if (props.modelKind === "mt") {
        charactersCostPer1M.value = props.modelProvider === "deepl" ? 25 : 20;
      } else if (props.modelKind === "search") {
        if (props.modelProvider === "jina") {
          customMeter.value = "tokens";
          customPer.value = 1_000_000;
          customCostPerUnit.value = 0.02;
        } else {
          customMeter.value = "requests";
          customPer.value = 1;
          customCostPerUnit.value =
            props.modelProvider === "serper"
              ? 0.001
              : props.modelProvider === "brave"
                ? 0.005
                : 0.008;
        }
      } else {
        inputCostPer1M.value = 1.5;
        outputCostPer1M.value = 6.0;
      }
    }
  },
  { immediate: true },
);

function toPriceItemInput(item: ModelPriceItem) {
  return {
    meter: item.meter,
    unitNanos: String(item.unitNanos),
    per: String(item.per),
    ...(item.tier ? { tier: item.tier } : {}),
    ...(item.billingIncrement != null
      ? { billingIncrement: String(item.billingIncrement) }
      : {}),
    ...(item.minBillableUnits != null
      ? { minBillableUnits: String(item.minBillableUnits) }
      : {}),
  };
}

function parseTieredItems() {
  try {
    return tieredItemsSchema.safeParse(
      JSON.parse(tieredItems.value.trim() || "[]"),
    );
  } catch {
    return undefined;
  }
}

function parseBillingIncrements() {
  try {
    return z
      .record(
        z.string(),
        z
          .string()
          .regex(/^[1-9][0-9]{0,18}$/)
          .refine(
            (value) =>
              /^[1-9][0-9]{0,18}$/.test(value) &&
              BigInt(value) <= 9223372036854775807n,
          ),
      )
      .safeParse(JSON.parse(billingIncrements.value.trim() || "{}"));
  } catch {
    return undefined;
  }
}

async function onSubmit() {
  formError.value = "";
  isSubmitting.value = true;

  try {
    const builtItems = buildModelPriceItems({
      inputUsdPer1M: inputCostPer1M.value,
      cachedInputUsdPer1M: cachedInputCostPer1M.value,
      cacheWriteUsdPer1M: cacheWriteCostPer1M.value,
      audioInputUsdPer1M: audioInputCostPer1M.value,
      outputUsdPer1M: outputCostPer1M.value,
      reasoningUsdPer1M: reasoningCostPer1M.value,
      audioUsdPerMin: audioCostPerMin.value,
      audioMinBillableSeconds: audioMinBillableSeconds.value,
      charactersUsdPer1M: charactersCostPer1M.value,
      customMeter: customMeter.value || undefined,
      customUsdPerUnit: customCostPerUnit.value,
      customPer: customPer.value,
    });
    const tiers = parseTieredItems();
    if (!tiers?.success) {
      formError.value = t("admin.routes.errors.invalidPriceTiers");
      return;
    }
    const baseItems = [...builtItems, ...preservedBaseItems.value];
    const increments = parseBillingIncrements();
    if (
      !increments?.success ||
      Object.keys(increments.data).some(
        (meter) => !baseItems.some((item) => item.meter === meter),
      )
    ) {
      formError.value = t("admin.routes.errors.invalidBillingIncrements");
      return;
    }
    const items = [
      ...baseItems.map((item) => ({
        ...item,
        billingIncrement: increments.data[item.meter],
      })),
      ...tiers.data,
    ];

    if (!items.length) {
      formError.value = t("admin.routes.errors.atLeastOnePriceRequired");
      isSubmitting.value = false;
      return;
    }

    const effectiveFromIso = new Date(effectiveFrom.value).toISOString();
    let success = false;

    if (isEditMode.value && props.editVersion) {
      success = await admin.updateEntity(
        "modelPrice",
        props.editVersion.id,
        ["effectiveFrom", "items"],
        {
          effectiveFrom: effectiveFromIso,
          items,
        },
      );
    } else {
      const payload = {
        modelId: props.modelId,
        version: Number(version.value),
        effectiveFrom: effectiveFromIso,
        items,
      };

      success = await admin.executeAction(
        "modelPrice",
        ["modelId", "version", "effectiveFrom", "items"],
        payload,
      );
    }

    if (!success) {
      formError.value = admin.error ? t(admin.error) : t("admin.failed");
      isSubmitting.value = false;
      return;
    }

    if (!isEditMode.value && publishImmediately.value) {
      const createdVersion = (
        admin.catalog.modelPrices as Array<Record<string, any>> | undefined
      )?.find(
        (mp) =>
          mp.modelId === props.modelId &&
          Number(mp.version) === Number(version.value),
      );

      if (createdVersion?.id) {
        const published = await admin.executeAction(
          "publish",
          ["target", "id", "effectiveFrom"],
          {
            target: "modelPrice",
            id: createdVersion.id,
            effectiveFrom: effectiveFromIso,
          },
        );
        if (!published) {
          formError.value = admin.error ? t(admin.error) : t("admin.failed");
          emit("success");
          return;
        }
      }
    }

    isOpen.value = false;
    emit("success");
  } catch (err: unknown) {
    formError.value = t(errorMessageKey(err));
  } finally {
    isSubmitting.value = false;
  }
}
</script>

<template>
  <AppModal
    v-model:open="isOpen"
    :title="
      isEditMode
        ? t('admin.routes.editPriceVersionTitle')
        : t('admin.routes.createPriceVersionTitle')
    "
    :ui="{ content: 'sm:max-w-lg' }"
  >
    <form class="space-y-4" @submit.prevent="onSubmit">
      <UAlert
        v-if="formError"
        color="error"
        variant="subtle"
        :title="formError"
        icon="i-lucide-alert-circle"
      />

      <UAlert
        v-if="isProviderCostMode"
        color="info"
        variant="subtle"
        :title="t('admin.routes.providerCostHint')"
        icon="i-lucide-info"
      />

      <div class="grid grid-cols-2 gap-3">
        <UFormField :label="t('admin.fields.version')">
          <UInput
            :model-value="`v${version}`"
            disabled
            class="w-full font-mono"
          />
        </UFormField>

        <UFormField :label="t('admin.fields.effectiveFrom')" required>
          <UInput
            v-model="effectiveFrom"
            type="datetime-local"
            required
            class="w-full text-xs"
          />
        </UFormField>
      </div>

      <UAlert
        v-if="effectiveFromWarning"
        color="warning"
        variant="subtle"
        :title="effectiveFromWarning"
        icon="i-lucide-alert-triangle"
      />

      <!-- LLM token pricing -->
      <div
        v-if="!modelKind || modelKind === 'llm' || modelKind === 'embed'"
        class="space-y-3 rounded-lg border border-default p-3 bg-muted/10"
      >
        <div class="font-medium text-xs text-muted">
          {{ t("admin.routes.llmPricingTitle") }}
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <UFormField :label="t('admin.routes.inputPer1M')">
            <UInput
              v-model.number="inputCostPer1M"
              type="number"
              step="0.0001"
              min="0"
              placeholder="1.50"
              icon="i-lucide-dollar-sign"
              class="w-full"
            />
          </UFormField>

          <UFormField :label="t('admin.routes.outputPer1M')">
            <UInput
              v-model.number="outputCostPer1M"
              type="number"
              step="0.0001"
              min="0"
              placeholder="6.00"
              icon="i-lucide-dollar-sign"
              class="w-full"
            />
          </UFormField>

          <UFormField :label="t('admin.routes.cachedInputPer1M')">
            <UInput
              v-model.number="cachedInputCostPer1M"
              type="number"
              step="0.0001"
              min="0"
              placeholder="0.0750"
              icon="i-lucide-dollar-sign"
              class="w-full"
            />
          </UFormField>

          <UFormField :label="t('admin.routes.cacheWritePer1M')">
            <UInput
              v-model.number="cacheWriteCostPer1M"
              type="number"
              step="0.0001"
              min="0"
              placeholder="3.75"
              icon="i-lucide-dollar-sign"
              class="w-full"
            />
          </UFormField>

          <UFormField :label="t('admin.routes.reasoningPer1M')">
            <UInput
              v-model.number="reasoningCostPer1M"
              type="number"
              step="0.0001"
              min="0"
              placeholder="2.19"
              icon="i-lucide-dollar-sign"
              class="w-full"
            />
          </UFormField>

          <UFormField :label="t('admin.routes.audioInputPer1M')">
            <UInput
              v-model.number="audioInputCostPer1M"
              type="number"
              step="0.0001"
              min="0"
              placeholder="3.00"
              icon="i-lucide-dollar-sign"
              class="w-full"
            />
          </UFormField>
        </div>
      </div>

      <!-- Audio pricing (STT / TTS) -->
      <div
        v-if="modelKind === 'stt' || modelKind === 'tts'"
        class="space-y-3 rounded-lg border border-default p-3 bg-muted/10"
      >
        <div class="font-medium text-xs text-muted">
          {{ t("admin.routes.audioPricingTitle") }}
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <UFormField :label="t('admin.routes.audioPerMin')">
            <UInput
              v-model.number="audioCostPerMin"
              type="number"
              step="0.0001"
              min="0"
              placeholder="0.006"
              icon="i-lucide-dollar-sign"
              class="w-full"
            />
          </UFormField>
          <UFormField
            :label="t('admin.routes.audioMinBillableSeconds')"
            :help="t('admin.routes.audioMinBillableSecondsHint')"
          >
            <UInput
              v-model.number="audioMinBillableSeconds"
              type="number"
              step="1"
              min="0"
              placeholder="10"
              class="w-full"
            />
          </UFormField>
        </div>
        <div
          v-if="modelKind === 'stt'"
          class="space-y-2 pt-2 border-t border-default"
        >
          <p class="text-xs text-muted">
            {{ t("admin.routes.sttTokenPricingHint") }}
          </p>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <UFormField :label="t('admin.routes.audioInputPer1M')">
              <UInput
                v-model.number="audioInputCostPer1M"
                type="number"
                step="0.0001"
                min="0"
                placeholder="3.00"
                icon="i-lucide-dollar-sign"
                class="w-full"
              />
            </UFormField>
            <UFormField :label="t('admin.routes.inputPer1M')">
              <UInput
                v-model.number="inputCostPer1M"
                type="number"
                step="0.0001"
                min="0"
                placeholder="0.30"
                icon="i-lucide-dollar-sign"
                class="w-full"
              />
            </UFormField>
            <UFormField :label="t('admin.routes.outputPer1M')">
              <UInput
                v-model.number="outputCostPer1M"
                type="number"
                step="0.0001"
                min="0"
                placeholder="2.50"
                icon="i-lucide-dollar-sign"
                class="w-full"
              />
            </UFormField>
          </div>
        </div>
      </div>

      <!-- MT pricing -->
      <div
        v-if="modelKind === 'mt'"
        class="space-y-3 rounded-lg border border-default p-3 bg-muted/10"
      >
        <div class="font-medium text-xs text-muted">
          {{ t("admin.routes.mtPricingTitle") }}
        </div>
        <UFormField :label="t('admin.routes.charactersPer1M')">
          <UInput
            v-model.number="charactersCostPer1M"
            type="number"
            step="0.01"
            min="0"
            placeholder="20.00"
            icon="i-lucide-dollar-sign"
            class="w-full"
          />
        </UFormField>
      </div>

      <!-- Custom unit pricing -->
      <div
        v-if="
          modelKind === 'image' ||
          modelKind === 'video' ||
          modelKind === 'search'
        "
        class="space-y-3 rounded-lg border border-default p-3 bg-muted/10"
      >
        <div class="font-medium text-xs text-muted">
          {{ t("admin.routes.mediaPricingTitle") }}
        </div>
        <div class="grid grid-cols-2 gap-3">
          <UFormField :label="t('admin.fields.meter')">
            <UInput
              v-model="customMeter"
              :list="meterOptionsId"
              placeholder="images / video_seconds"
              class="w-full font-mono text-xs"
            />
            <datalist :id="meterOptionsId">
              <option
                v-for="meter in meterOptions"
                :key="meter"
                :value="meter"
              />
            </datalist>
          </UFormField>
          <UFormField :label="t('admin.routes.costPerUnit')">
            <UInput
              v-model.number="customCostPerUnit"
              type="number"
              step="0.001"
              min="0"
              placeholder="0.04"
              icon="i-lucide-dollar-sign"
              class="w-full"
            />
          </UFormField>
        </div>
      </div>

      <UFormField
        :label="t('admin.routes.priceTiers')"
        :description="t('admin.routes.priceTiersHint')"
      >
        <UTextarea v-model="tieredItems" class="w-full font-mono" :rows="4" />
      </UFormField>

      <UFormField
        :label="t('admin.routes.billingIncrements')"
        :description="t('admin.routes.billingIncrementsHint')"
      >
        <UTextarea
          v-model="billingIncrements"
          class="w-full font-mono"
          :rows="2"
        />
      </UFormField>

      <!-- Publish immediately toggle -->
      <div
        v-if="!isEditMode"
        class="flex items-center justify-between rounded-lg border border-default p-3"
      >
        <div>
          <div class="text-xs font-semibold">
            {{ t("admin.routes.publishImmediately") }}
          </div>
          <div class="text-xs text-muted">
            {{ t("admin.routes.publishImmediatelyDesc") }}
          </div>
        </div>
        <USwitch v-model="publishImmediately" />
      </div>

      <div
        class="flex items-center gap-2 pt-2 border-t border-default"
        :class="isEditMode ? 'justify-between' : 'justify-end'"
      >
        <UButton
          v-if="isEditMode"
          type="button"
          color="error"
          variant="ghost"
          size="sm"
          icon="i-lucide-trash-2"
          @click="
            isOpen = false;
            emit('delete');
          "
        >
          {{ t("common.delete") }}
        </UButton>
        <div class="flex items-center gap-2">
          <UButton
            color="neutral"
            variant="outline"
            size="sm"
            @click="isOpen = false"
          >
            {{ t("common.cancel") }}
          </UButton>
          <UButton
            type="submit"
            color="primary"
            size="sm"
            :loading="isSubmitting"
          >
            {{ t("common.save") }}
          </UButton>
        </div>
      </div>
    </form>
  </AppModal>
</template>
