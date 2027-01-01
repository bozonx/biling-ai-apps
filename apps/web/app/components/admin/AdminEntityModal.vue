<script setup lang="ts">
import { legacyModelCapabilitiesSchema } from "@billing/contracts";
import {
  adminActionDefinitions,
  adminEditFieldDefinitions,
} from "~/utils/admin-definitions";
import {
  getFieldConfig,
  type AdminFieldScope,
  type SelectOption,
} from "~/utils/admin-field-config";

import {
  creditsToMilliString,
  milliToCreditsInput,
} from "~/utils/markup-helpers";

const props = withDefaults(
  defineProps<{
    action: string;
    mode?: "create" | "edit";
    initialData?: Record<string, any>;
    lockedFields?: string[];
    disabledFields?: string[];
    disabledFieldHints?: Record<string, string>;
    scope?: AdminFieldScope;
    canDelete?: boolean;
  }>(),
  {
    mode: "create",
    initialData: () => ({}),
    lockedFields: () => [],
    disabledFields: () => [],
    disabledFieldHints: () => ({}),
    scope: undefined,
    canDelete: false,
  },
);

const emit = defineEmits<{
  (e: "success"): void;
  (e: "delete"): void;
}>();

const isOpen = defineModel<boolean>("open", { default: false });

const { t } = useI18n();
const admin = useAdminStore();

const createdSecret = ref("");
const formError = ref("");
const values = reactive<Record<string, any>>({});
const initialSnapshot = ref("");

const isDirty = computed(
  () =>
    isOpen.value &&
    !createdSecret.value &&
    JSON.stringify(values) !== initialSnapshot.value,
);

const fields = computed(() => {
  if (props.mode === "edit") {
    return (
      adminEditFieldDefinitions[props.action] ??
      adminActionDefinitions[props.action] ??
      []
    );
  }
  return adminActionDefinitions[props.action] ?? [];
});

const modalTitle = computed(() => {
  const entityLabel = t(localeKeyFor(actionTitles, props.action));
  if (props.mode === "edit") {
    const identifier =
      props.initialData?.name ||
      props.initialData?.code ||
      props.initialData?.key ||
      (props.initialData?.id
        ? `${String(props.initialData.id).slice(0, 8)}...`
        : entityLabel);
    return t("admin.modal.editTitle", { name: identifier });
  }
  const baseTitle = t("admin.modal.createTitle", { entity: entityLabel });
  if (props.lockedFields.includes("version") && values.version) {
    return `${baseTitle} (v${values.version})`;
  }
  return baseTitle;
});

function initValues() {
  createdSecret.value = "";
  formError.value = "";

  for (const key of Object.keys(values)) {
    delete values[key];
  }

  const currentFields = fields.value;

  for (const field of currentFields) {
    const config = getFieldConfig(props.action, field);

    let existing = props.initialData?.[field];
    if (field === "capabilities" && existing && typeof existing === "object") {
      existing = Object.fromEntries(
        Object.entries(existing).filter(
          ([key]) => !Object.hasOwn(legacyModelCapabilitiesSchema.shape, key),
        ),
      );
    }
    if (field === "creditsMilli") {
      values[field] = milliToCreditsInput(existing ?? "1");
      continue;
    }
    if (existing !== undefined && existing !== null) {
      if (config.control === "json") {
        values[field] =
          typeof existing === "object"
            ? JSON.stringify(existing, null, 2)
            : String(existing);
      } else if (config.control === "multiselect") {
        values[field] = Array.isArray(existing) ? [...existing] : [existing];
      } else if (config.control === "switch") {
        values[field] = existing === true || existing === "true";
      } else if (field === "enumValues" || field === "events") {
        values[field] = Array.isArray(existing)
          ? existing.join(", ")
          : String(existing);
      } else if (config.control === "number" && config.scale) {
        values[field] = Number(existing) / config.scale;
      } else {
        values[field] = existing;
      }
      continue;
    }

    // Default initialization for create mode
    if (config.control === "multiselect") {
      values[field] = [];
    } else if (config.control === "json") {
      values[field] = config.template
        ? JSON.stringify(config.template, null, 2)
        : "";
    } else if (config.control === "switch") {
      values[field] = Boolean(config.defaultValue);
    } else if (config.control === "number") {
      values[field] = isOptionalField(field)
        ? (config.defaultValue ?? "")
        : (config.defaultValue ?? config.min ?? 1);
    } else if (config.control === "select" || config.control === "segmented") {
      if (config.options && config.options.length > 0) {
        values[field] = config.options[0];
      } else if (config.getCatalogOptions) {
        const opts = config.getCatalogOptions(
          admin.catalog,
          values,
          props.scope,
        );
        values[field] = opts[0]?.value ?? "";
      } else {
        values[field] = "";
      }
    } else {
      values[field] = config.defaultValue ?? "";
    }
  }

  initialSnapshot.value = JSON.stringify(values);
}

watch(
  [() => isOpen.value, () => props.action, () => props.mode],
  ([newOpen]) => {
    if (newOpen) {
      initValues();
    }
  },
  { immediate: true },
);

const AI_MODEL_LLM_CAPABILITY_FIELDS = [
  "canUseImages",
  "canUseAudio",
  "canUseVideo",
  "canUsePdf",
  "canUseTools",
  "supportsReasoning",
  "supportsStructuredOutput",
  "supportsWebSearch",
] as const;

const AI_MODEL_STT_CAPABILITY_FIELDS = ["supportsDiarization"] as const;

function isAiModelFieldVisibleForKind(field: string, kind: string): boolean {
  if (field === "contextWindowTokens") {
    return kind === "llm" || kind === "embed";
  }
  if (field === "maxOutputTokens") {
    return kind === "llm";
  }
  if ((AI_MODEL_LLM_CAPABILITY_FIELDS as readonly string[]).includes(field)) {
    return kind === "llm";
  }
  if ((AI_MODEL_STT_CAPABILITY_FIELDS as readonly string[]).includes(field)) {
    return kind === "stt";
  }
  return true;
}

watch(
  () => values.kind,
  (newKind) => {
    if (props.action === "aiModel" && newKind && isOpen.value) {
      if (props.mode === "edit" && props.initialData?.kind !== newKind) {
        values.capabilities = "{}";
      }
      if (props.mode === "create") {
        const availableProviders = getSelectOptions("provider").map(
          (o) => o.value,
        );
        if (
          availableProviders.length > 0 &&
          !availableProviders.includes(values.provider)
        ) {
          values.provider = availableProviders[0];
        }
      }
      const availableVariants = getSelectOptions("variant").map((o) => o.value);
      if (
        availableVariants.length > 0 &&
        !availableVariants.includes(values.variant)
      ) {
        values.variant = availableVariants[0];
      }
      if (newKind !== "llm" && newKind !== "embed") {
        values.contextWindowTokens = "";
      }
      if (newKind !== "llm") {
        values.maxOutputTokens = "";
        for (const cap of AI_MODEL_LLM_CAPABILITY_FIELDS) {
          values[cap] = false;
        }
      }
      if (newKind !== "stt") {
        for (const cap of AI_MODEL_STT_CAPABILITY_FIELDS) {
          values[cap] = false;
        }
      }
    }
    if (
      props.action === "plan" &&
      newKind &&
      isOpen.value &&
      props.scope?.productCode
    ) {
      if (newKind !== "bundle") {
        values.productScope = [props.scope.productCode];
      } else {
        const current = Array.isArray(values.productScope)
          ? [...values.productScope]
          : [];
        if (!current.includes(props.scope.productCode)) {
          current.unshift(props.scope.productCode);
        }
        values.productScope = current;
      }
    }
  },
);

watch(
  () => values.type,
  (newType) => {
    if (
      props.action === "entitlementKey" &&
      newType &&
      isOpen.value &&
      props.mode === "create"
    ) {
      values.merge = newType === "bool" ? "or" : "max";
      if (newType !== "enum") {
        values.enumValues = "";
      }
    }
  },
);

watch(
  () => values.provider,
  (newProvider) => {
    if (
      props.action === "aiModel" &&
      newProvider &&
      isOpen.value &&
      props.mode === "create"
    ) {
      const availableModels = getSelectOptions("model").map((o) => o.value);
      if (
        availableModels.length > 0 &&
        (!values.model || !availableModels.includes(values.model))
      ) {
        values.model = availableModels[0];
      }
      const availableVariants = getSelectOptions("variant").map((o) => o.value);
      if (
        availableVariants.length > 0 &&
        (!values.variant || !availableVariants.includes(values.variant))
      ) {
        values.variant = availableVariants[0];
      }
    }
  },
);

function getSelectOptions(field: string): SelectOption[] {
  const config = getFieldConfig(props.action, field);
  const labels = config.optionLabels;
  if (config.getCatalogOptions) {
    const opts = config.getCatalogOptions(admin.catalog, values, props.scope);
    if (labels) {
      return opts.map((opt) => ({
        value: opt.value,
        label: t(localeKeyFor(labels, opt.value)),
      }));
    }
    return opts;
  }
  if (config.options && labels) {
    return config.options.map((opt) => ({
      value: opt,
      label: t(localeKeyFor(labels, opt)),
    }));
  }
  if (config.options) {
    return config.options.map((opt) => ({
      value: opt,
      label: opt,
    }));
  }
  return [];
}

function getMultiselectOptions(field: string): SelectOption[] {
  const config = getFieldConfig(props.action, field);
  const labels = config.optionLabels;
  if (config.getCatalogOptions) {
    return config.getCatalogOptions(admin.catalog, values, props.scope);
  }
  if (config.options && labels) {
    return config.options.map((opt) => ({
      value: opt,
      label: t(localeKeyFor(labels, opt)),
    }));
  }
  return [];
}

function toggleMultiselectValue(field: string, val: string) {
  if (!Array.isArray(values[field])) {
    values[field] = [];
  }
  const current = values[field] as string[];
  const idx = current.indexOf(val);
  if (idx >= 0) {
    current.splice(idx, 1);
  } else {
    current.push(val);
  }
}

function selectAllMultiselect(field: string) {
  const opts = getMultiselectOptions(field);
  values[field] = opts.map((o) => o.value);
}

function clearMultiselect(field: string) {
  values[field] = [];
}

function isMultiselected(field: string, val: string): boolean {
  if (!Array.isArray(values[field])) return false;
  return (values[field] as string[]).includes(val);
}

const resolvedProductId = computed(() =>
  String(
    values.productId ||
      props.initialData?.productId ||
      props.scope?.productId ||
      "",
  ),
);

const entitlementType = computed(() =>
  props.mode === "edit" ? props.initialData?.type : values.type,
);

const visibleFields = computed(() => {
  const locked =
    props.mode === "create" && props.lockedFields.length
      ? new Set(props.lockedFields)
      : null;
  return fields.value.filter((f) => {
    if (
      props.action === "aiModel" &&
      !isAiModelFieldVisibleForKind(f, String(values.kind ?? ""))
    ) {
      return false;
    }
    if (
      props.action === "feature" &&
      f === "defaultModelId" &&
      values.pricing === "fixed"
    ) {
      return false;
    }
    if (
      props.action === "entitlementKey" &&
      f === "enumValues" &&
      entitlementType.value !== "enum"
    ) {
      return false;
    }
    if (
      props.action === "plan" &&
      f === "productScope" &&
      values.kind !== "bundle" &&
      Boolean(props.scope?.productCode)
    ) {
      return false;
    }
    if (
      locked &&
      locked.has(f) &&
      values[f] !== undefined &&
      values[f] !== ""
    ) {
      return false;
    }
    return true;
  });
});

const mainVisibleFields = computed(() =>
  visibleFields.value.filter((f) => f !== "isActive"),
);

const hasActiveToggle = computed(() =>
  visibleFields.value.includes("isActive"),
);

function getFieldHint(field: string): string | undefined {
  if (props.action === "limitPolicy" && field === "max") {
    const meter = String(values.meter ?? "");
    if (meter === "requests") return t("admin.limits.maxHint.requests");
    if (meter === "credits") return t("admin.limits.maxHint.credits");
    if (meter === "cost_nanos") return t("admin.limits.maxHint.cost_nanos");
  }
  return undefined;
}

function isOptionalField(field: string): boolean {
  if (
    field === "enumValues" &&
    props.action === "entitlementKey" &&
    entitlementType.value === "enum"
  ) {
    return false;
  }
  return [
    "enumValues",
    "status",
    "visibility",
    "display",
    "creditGrants",
    "limits",
    "entitlements",
    "description",
    "requires",
    "defaultModelId",
    "defaultHoldTtlSec",
    "overPolicy",
    "capabilities",
    "displayName",
    "contextWindowTokens",
    "maxOutputTokens",
    "sortOrder",
  ].includes(field);
}

function isFieldDisabled(field: string): boolean {
  return props.disabledFields.includes(field);
}

async function onSubmit() {
  formError.value = "";
  const submitValues: Record<string, any> = { ...values };
  if (props.action === "aiModel") {
    const kind = String(submitValues.kind ?? "");
    if (kind !== "llm" && kind !== "embed") {
      submitValues.contextWindowTokens = "";
    }
    if (kind !== "llm") {
      submitValues.maxOutputTokens = "";
      for (const cap of AI_MODEL_LLM_CAPABILITY_FIELDS) {
        submitValues[cap] = false;
      }
    }
    if (kind !== "stt") {
      for (const cap of AI_MODEL_STT_CAPABILITY_FIELDS) {
        submitValues[cap] = false;
      }
    }
  }
  if (props.action === "feature" && submitValues.pricing === "fixed") {
    submitValues.defaultModelId = "";
  }
  if (props.action === "entitlementKey" && entitlementType.value !== "enum") {
    submitValues.enumValues = "";
  }
  if (props.action === "plan" && !isFieldDisabled("productScope")) {
    const scopeList = Array.isArray(submitValues.productScope)
      ? submitValues.productScope
      : [];
    if (submitValues.kind === "bundle") {
      if (scopeList.length < 2) {
        formError.value = t("admin.plans.bundleMinProducts");
        return;
      }
    } else if (props.scope?.productCode) {
      submitValues.productScope = [props.scope.productCode];
    } else if (scopeList.length !== 1) {
      formError.value = t("admin.plans.singleProductRequired");
      return;
    }
  }
  if (fields.value.includes("creditsMilli")) {
    const creditsMilli = creditsToMilliString(submitValues.creditsMilli);
    if (!creditsMilli || creditsMilli === "0") {
      formError.value = t("admin.modal.creditsInvalid");
      return;
    }
    submitValues.creditsMilli = creditsMilli;
  }
  for (const field of fields.value) {
    const config = getFieldConfig(props.action, field);
    if (
      config.control === "number" &&
      config.scale &&
      submitValues[field] !== undefined &&
      submitValues[field] !== ""
    ) {
      submitValues[field] = Math.round(
        Number(submitValues[field]) * config.scale,
      );
    }
  }
  if (props.mode === "create") {
    const success = await admin.executeAction(
      props.action,
      fields.value,
      submitValues,
    );
    if (success) {
      if (admin.secret) {
        createdSecret.value = admin.secret;
      } else {
        isOpen.value = false;
        emit("success");
      }
    } else {
      formError.value = admin.error ? t(admin.error) : t("admin.failed");
    }
  } else {
    const id = props.initialData?.id;
    const extra: Record<string, unknown> = {};
    if (props.action === "productAiModel") {
      extra.productId = props.initialData?.productId;
      extra.modelId = props.initialData?.modelId;
    }
    const success = await admin.updateEntity(
      props.action,
      id,
      fields.value.filter((field) => !isFieldDisabled(field)),
      submitValues,
      extra,
    );
    if (success) {
      isOpen.value = false;
      emit("success");
    } else {
      formError.value = admin.error ? t(admin.error) : t("admin.failed");
    }
  }
}

function handleClose() {
  isOpen.value = false;
}
</script>

<template>
  <AppModal
    v-model:open="isOpen"
    :title="modalTitle"
    :prevent-close="isDirty"
    :ui="{ content: 'sm:max-w-xl' }"
  >
    <div class="space-y-4">
      <!-- Entity context badge when editing -->
      <AppEntityId
        v-if="mode === 'edit' && initialData?.id"
        :id="String(initialData.id)"
        :code="initialData.code ? String(initialData.code) : undefined"
      />

      <!-- Secret notification after API key creation -->
      <div
        v-if="createdSecret"
        class="space-y-3 rounded-lg border border-warning-500/30 bg-warning-500/10 p-4"
      >
        <div
          class="flex items-center gap-2 text-warning-500 font-semibold text-sm"
        >
          <UIcon name="i-lucide-key" class="w-5 h-5" />
          <span>{{ t("admin.modal.keySecretNotice") }}</span>
        </div>
        <AppCopyValue :value="createdSecret" />
        <div class="flex justify-end pt-2">
          <UButton color="primary" size="sm" @click="isOpen = false">
            {{ t("common.close") }}
          </UButton>
        </div>
      </div>

      <!-- Form for editing / creating -->
      <form v-else class="space-y-4" @submit.prevent="onSubmit">
        <UAlert
          v-if="formError"
          color="error"
          variant="subtle"
          :title="formError"
          icon="i-lucide-alert-circle"
        />

        <!-- Dynamic fields -->
        <UFormField
          v-for="field in mainVisibleFields"
          :key="field"
          :hint="getFieldHint(field)"
          :description="
            isFieldDisabled(field) ? disabledFieldHints[field] : undefined
          "
          :required="
            mode === 'create' &&
            !isOptionalField(field) &&
            !isFieldDisabled(field) &&
            getFieldConfig(action, field).control !== 'switch'
          "
        >
          <template #label>
            <span class="inline-flex items-center gap-1.5">
              <span>{{
                action === "quotaKey" && field === "key"
                  ? t("admin.fields.quotaKey")
                  : t(localeKeyFor(fieldLabels, field))
              }}</span>
              <CommonInfoTooltip
                v-if="lookupLocaleKey(fieldHints, field)"
                :text="t(localeKeyFor(fieldHints, field))"
                wide
              />
            </span>
          </template>

          <UFieldGroup
            v-if="getFieldConfig(action, field).control === 'segmented'"
            role="group"
            :aria-label="t(localeKeyFor(fieldLabels, field))"
          >
            <UButton
              v-for="option in getSelectOptions(field)"
              :key="option.value"
              type="button"
              :label="option.label"
              :color="values[field] === option.value ? 'primary' : 'neutral'"
              :variant="values[field] === option.value ? 'solid' : 'outline'"
              :aria-pressed="values[field] === option.value"
              :disabled="isFieldDisabled(field)"
              @click="values[field] = option.value"
            />
          </UFieldGroup>

          <!-- 1. Select Control -->
          <template
            v-else-if="getFieldConfig(action, field).control === 'select'"
          >
            <div v-if="getSelectOptions(field).length > 0" class="w-full">
              <USelect
                v-model="values[field]"
                :items="getSelectOptions(field)"
                :disabled="isFieldDisabled(field)"
                class="w-full"
                :placeholder="t('admin.selectPlaceholder')"
              />
            </div>
            <div
              v-else
              class="flex items-center justify-between rounded-lg border border-dashed border-default px-3 py-2 text-xs text-muted"
            >
              <span>{{ t("admin.noItemsInCatalog") }}</span>
              <UInput
                v-model="values[field]"
                placeholder="UUID"
                class="w-64 font-mono text-xs"
              />
            </div>
          </template>

          <!-- 2. Multiselect Control -->
          <template
            v-else-if="getFieldConfig(action, field).control === 'multiselect'"
          >
            <div
              class="space-y-2 rounded-lg border border-default p-3 bg-muted/10"
              :class="{
                'opacity-60': isFieldDisabled(field),
              }"
            >
              <div
                class="flex items-center justify-between pb-1 border-b border-default text-xs"
              >
                <span class="text-muted font-medium">
                  {{ values[field]?.length || 0 }}
                  {{ t("common.viewAll").toLowerCase() }}
                </span>
                <div class="flex items-center gap-3">
                  <UButton
                    variant="link"
                    color="neutral"
                    size="xs"
                    class="p-0 text-xs"
                    :disabled="isFieldDisabled(field)"
                    @click.prevent="selectAllMultiselect(field)"
                  >
                    {{ t("admin.selectAll") }}
                  </UButton>
                  <UButton
                    variant="link"
                    color="neutral"
                    size="xs"
                    class="p-0 text-xs"
                    :disabled="isFieldDisabled(field)"
                    @click.prevent="clearMultiselect(field)"
                  >
                    {{ t("admin.clearAll") }}
                  </UButton>
                </div>
              </div>

              <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                <label
                  v-for="opt in getMultiselectOptions(field)"
                  :key="opt.value"
                  class="flex items-center gap-2 cursor-pointer select-none rounded p-1.5 hover:bg-muted/30 transition-colors"
                >
                  <UCheckbox
                    :model-value="isMultiselected(field, opt.value)"
                    :disabled="isFieldDisabled(field)"
                    @update:model-value="
                      toggleMultiselectValue(field, opt.value)
                    "
                  />
                  <span class="text-xs font-medium">{{ opt.label }}</span>
                </label>
              </div>
            </div>
          </template>

          <!-- 2.5. Switch Control -->
          <template
            v-else-if="getFieldConfig(action, field).control === 'switch'"
          >
            <USwitch
              v-model="values[field]"
              :disabled="isFieldDisabled(field)"
            />
          </template>

          <template v-else-if="field === 'creditsMilli'">
            <UInput
              v-model="values[field]"
              inputmode="decimal"
              class="w-full"
              required
            />
          </template>

          <!-- 3. Number Control -->
          <template
            v-else-if="getFieldConfig(action, field).control === 'number'"
          >
            <AppNumberInput
              v-model="values[field]"
              :min="getFieldConfig(action, field).min"
              :max="getFieldConfig(action, field).max"
              :step="getFieldConfig(action, field).step"
              :placeholder="t(localeKeyFor(fieldLabels, field))"
              :required="!isOptionalField(field)"
            />
          </template>

          <!-- 4. Datetime Control -->
          <template
            v-else-if="getFieldConfig(action, field).control === 'datetime'"
          >
            <AppDateTimeInput
              v-model="values[field]"
              :placeholder="t(localeKeyFor(fieldLabels, field))"
              required
            />
          </template>

          <!-- 5. Requirements Control -->
          <template v-else-if="field === 'requires'">
            <AdminRequirementsEditor
              v-model="values[field]"
              :product-id="resolvedProductId"
            />
          </template>

          <!-- 5b. Quota Over-Limit Policy Control -->
          <template v-else-if="field === 'overPolicy'">
            <AdminOverPolicyEditor v-model="values[field]" />
          </template>

          <!-- 6. JSON Control -->
          <template
            v-else-if="getFieldConfig(action, field).control === 'json'"
          >
            <AppJsonTextarea
              v-model="values[field]"
              :template="getFieldConfig(action, field).template"
            />
          </template>

          <!-- 6. Default Text Control -->
          <template v-else>
            <UInput
              v-model="values[field]"
              :placeholder="getFieldConfig(action, field).placeholder"
              class="w-full"
              :required="!isOptionalField(field)"
            />
          </template>
        </UFormField>

        <UAlert
          v-if="action === 'limitPolicy' && values.meter === 'cost_nanos'"
          color="info"
          variant="subtle"
          :description="t('admin.limits.costNanosNotice')"
          icon="i-lucide-info"
        />

        <!-- Active status switch at the bottom of the form -->
        <div
          v-if="hasActiveToggle"
          class="flex items-center justify-between gap-4 border-t border-default pt-4"
        >
          <span class="inline-flex items-center gap-1.5 text-sm font-medium">
            <span>{{ t(localeKeyFor(fieldLabels, "isActive")) }}</span>
            <CommonInfoTooltip
              v-if="lookupLocaleKey(fieldHints, 'isActive')"
              :text="t(localeKeyFor(fieldHints, 'isActive'))"
              wide
            />
          </span>
          <USwitch
            v-model="values.isActive"
            :disabled="isFieldDisabled('isActive')"
          />
        </div>

        <div
          class="flex items-center gap-3 pt-4"
          :class="
            mode === 'edit' && canDelete ? 'justify-between' : 'justify-end'
          "
        >
          <UButton
            v-if="mode === 'edit' && canDelete"
            color="error"
            variant="ghost"
            icon="i-lucide-trash-2"
            @click="emit('delete')"
          >
            {{ t("common.delete") }}
          </UButton>
          <div class="flex items-center gap-3">
            <UButton color="neutral" variant="ghost" @click="handleClose">
              {{ t("common.cancel") }}
            </UButton>
            <UButton type="submit" color="primary" :loading="admin.busy">
              {{ mode === "create" ? t("common.create") : t("common.save") }}
            </UButton>
          </div>
        </div>
      </form>
    </div>
  </AppModal>
</template>
