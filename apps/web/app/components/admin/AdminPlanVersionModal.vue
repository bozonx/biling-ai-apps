<script setup lang="ts">
interface LimitRuleRow {
  scope: "account" | "actor";
  window: "minute" | "hour" | "day" | "month";
  meter: "requests" | "credits" | "cost_nanos";
  max: string;
  feature: string;
}

interface CustomEntitlementRow {
  key: string;
  value: string;
}

interface ProductVersionDraft {
  credits: number | undefined;
  trialCredits: number | undefined;
  knownEntitlements: Record<string, string>;
  customEntitlements: CustomEntitlementRow[];
  limits: LimitRuleRow[];
}

const props = defineProps<{
  planId: string;
  planKind?: string;
  productScope: string[];
  nextVersion: number;
  editVersionId?: string | null;
  initialData?: Record<string, any> | null;
}>();

const emit = defineEmits<{
  (e: "success"): void;
}>();

const isOpen = defineModel<boolean>("open", { default: false });
const { t, te } = useI18n();
const admin = useAdminStore();

const isSubmitting = ref(false);
const formError = ref("");
const publishImmediately = ref(false);

const ANY_BASE_PLAN = "__any__";
const creditGrantInterval = ref<"day" | "week" | "month" | "year">("month");
const creditGrantIntervalCount = ref<number>(1);
const requiresBasePlanId = ref<string>(ANY_BASE_PLAN);
const drafts = reactive<Record<string, ProductVersionDraft>>({});

const basePlanOptions = computed(() => {
  const plans = (admin.catalog.plans ?? []) as Array<Record<string, any>>;
  const matching = plans.filter(
    (p) =>
      p.kind === "base" &&
      p.id !== props.planId &&
      Array.isArray(p.productScope) &&
      props.productScope.some((code) => p.productScope.includes(code)),
  );
  return [
    { value: ANY_BASE_PLAN, label: t("admin.planDetail.anyBasePlan") },
    ...matching.map((p) => ({
      value: String(p.id),
      label: `${p.name} (${p.code})`,
    })),
  ];
});

const intervalOptions = computed(() =>
  (["day", "week", "month", "year"] as const).map((val) => ({
    value: val,
    label: te(`admin.enums.grantInterval.${val}`)
      ? t(`admin.enums.grantInterval.${val}`)
      : val,
  })),
);

const scopeOptions = computed(() => [
  { value: "account", label: t("admin.planDetail.limitScopes.account") },
  { value: "actor", label: t("admin.planDetail.limitScopes.actor") },
]);

const windowOptions = computed(() =>
  (["minute", "hour", "day", "month"] as const).map((val) => ({
    value: val,
    label: te(`admin.enums.limitWindow.${val}`)
      ? t(`admin.enums.limitWindow.${val}`)
      : val,
  })),
);

const meterOptions = computed(() =>
  (["requests", "credits", "cost_nanos"] as const).map((val) => ({
    value: val,
    label: te(`admin.enums.limitMeter.${val}`)
      ? t(`admin.enums.limitMeter.${val}`)
      : val,
  })),
);

const boolOptions = computed(() => [
  { value: "__unset__", label: t("admin.planDetail.entitlementUnset") },
  { value: "true", label: t("admin.enums.yes") },
  { value: "false", label: t("admin.enums.no") },
]);

function findProductByCode(code: string): Record<string, any> | null {
  const list = (admin.catalog.products ?? []) as Array<Record<string, any>>;
  return list.find((p) => p.code === code) ?? null;
}

function getEntitlementKeysForProduct(
  code: string,
): Array<Record<string, any>> {
  const product = findProductByCode(code);
  if (!product?.id) return [];
  const list = (admin.catalog.entitlementKeys ?? []) as Array<
    Record<string, any>
  >;
  return list.filter((ek) => ek.productId === product.id);
}

function getEnumOptions(ek: Record<string, any>) {
  const vals = Array.isArray(ek.enumValues) ? ek.enumValues : [];
  return [
    { value: "__unset__", label: t("admin.planDetail.entitlementUnset") },
    ...vals.map((v: unknown) => ({ value: String(v), label: String(v) })),
  ];
}

function initForm() {
  formError.value = "";
  publishImmediately.value = false;

  for (const key of Object.keys(drafts)) {
    delete drafts[key];
  }

  const src = props.initialData ?? null;
  creditGrantInterval.value =
    (src?.creditGrantInterval as "day" | "week" | "month" | "year") || "month";
  creditGrantIntervalCount.value = Number(src?.creditGrantIntervalCount) || 1;
  requiresBasePlanId.value = src?.requiresBasePlanId
    ? String(src.requiresBasePlanId)
    : ANY_BASE_PLAN;

  const srcGrants = (src?.creditGrants ?? {}) as Record<string, unknown>;
  const srcTrialGrants = (src?.trialCreditGrants ?? {}) as Record<
    string,
    unknown
  >;
  const srcEntitlements = (src?.entitlements ?? {}) as Record<
    string,
    Record<string, unknown>
  >;
  const srcLimits = (src?.limits ?? {}) as Record<
    string,
    Array<Record<string, unknown>>
  >;

  for (const code of props.productScope) {
    const rawMilli = srcGrants[code];
    const credits =
      rawMilli !== undefined && rawMilli !== null && rawMilli !== ""
        ? Number(rawMilli) / 1000
        : undefined;
    const rawTrialMilli = srcTrialGrants[code];
    const trialCredits =
      rawTrialMilli !== undefined &&
      rawTrialMilli !== null &&
      rawTrialMilli !== ""
        ? Number(rawTrialMilli) / 1000
        : undefined;

    const knownKeys = getEntitlementKeysForProduct(code);
    const knownKeySet = new Set(knownKeys.map((ek) => String(ek.key)));
    const knownEntitlements: Record<string, string> = {};
    const customEntitlements: CustomEntitlementRow[] = [];

    const productEnts = srcEntitlements[code] ?? {};
    for (const ek of knownKeys) {
      const k = String(ek.key);
      const val = productEnts[k];
      if (val !== undefined && val !== null) {
        knownEntitlements[k] = String(val);
      } else {
        knownEntitlements[k] =
          ek.type === "bool" || ek.type === "enum" ? "__unset__" : "";
      }
    }

    for (const [k, val] of Object.entries(productEnts)) {
      if (!knownKeySet.has(k) && val !== undefined && val !== null) {
        customEntitlements.push({ key: k, value: String(val) });
      }
    }

    const productLimits = Array.isArray(srcLimits[code])
      ? srcLimits[code].map((rule) => ({
          scope: (rule.scope as "account" | "actor") || "account",
          window: (rule.window as "minute" | "hour" | "day" | "month") || "day",
          meter:
            (rule.meter as "requests" | "credits" | "cost_nanos") || "requests",
          max: String(rule.max ?? "100"),
          feature: rule.feature ? String(rule.feature) : "",
        }))
      : [];

    drafts[code] = {
      credits: Number.isFinite(credits) ? credits : undefined,
      trialCredits: Number.isFinite(trialCredits) ? trialCredits : undefined,
      knownEntitlements,
      customEntitlements,
      limits: productLimits,
    };
  }
}

watch(
  () => isOpen.value,
  (open) => {
    if (open) {
      initForm();
    }
  },
  { immediate: true },
);

function addCustomEntitlement(code: string) {
  drafts[code]?.customEntitlements.push({ key: "", value: "" });
}

function removeCustomEntitlement(code: string, idx: number) {
  drafts[code]?.customEntitlements.splice(idx, 1);
}

function addLimitRule(code: string) {
  drafts[code]?.limits.push({
    scope: "account",
    window: "day",
    meter: "requests",
    max: "100",
    feature: "",
  });
}

function removeLimitRule(code: string, idx: number) {
  drafts[code]?.limits.splice(idx, 1);
}

function parseCustomValue(raw: string): boolean | number | string {
  const trimmed = raw.trim();
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed !== "" && !Number.isNaN(Number(trimmed))) return Number(trimmed);
  return trimmed;
}

async function onSubmit() {
  formError.value = "";
  isSubmitting.value = true;

  try {
    const creditGrants: Record<string, string> = {};
    const trialCreditGrants: Record<string, string> = {};
    const entitlements: Record<
      string,
      Record<string, boolean | number | string>
    > = {};
    const limits: Record<
      string,
      Array<{
        scope: "account" | "actor";
        window: "minute" | "hour" | "day" | "month";
        meter: "requests" | "credits" | "cost_nanos";
        max: string;
        feature?: string;
      }>
    > = {};

    for (const code of props.productScope) {
      const draft = drafts[code];
      if (!draft) continue;

      if (
        draft.credits !== undefined &&
        draft.credits !== null &&
        Number.isFinite(Number(draft.credits)) &&
        Number(draft.credits) > 0
      ) {
        creditGrants[code] = String(Math.round(Number(draft.credits) * 1000));
      }

      if (
        draft.trialCredits !== undefined &&
        draft.trialCredits !== null &&
        Number.isFinite(Number(draft.trialCredits)) &&
        Number(draft.trialCredits) > 0
      ) {
        trialCreditGrants[code] = String(
          Math.round(Number(draft.trialCredits) * 1000),
        );
      }

      const productEnts: Record<string, boolean | number | string> = {};
      const knownKeys = getEntitlementKeysForProduct(code);
      for (const ek of knownKeys) {
        const k = String(ek.key);
        const rawVal = draft.knownEntitlements[k];
        if (!rawVal || rawVal === "__unset__") continue;
        if (ek.type === "bool") {
          productEnts[k] = rawVal === "true";
        } else if (ek.type === "int") {
          const num = Number(rawVal);
          if (Number.isSafeInteger(num) && num >= 0) productEnts[k] = num;
        } else {
          productEnts[k] = rawVal;
        }
      }

      for (const row of draft.customEntitlements) {
        const k = row.key.trim();
        if (!k || row.value.trim() === "") continue;
        productEnts[k] = parseCustomValue(row.value);
      }

      if (Object.keys(productEnts).length > 0) {
        entitlements[code] = productEnts;
      }

      if (draft.limits.length > 0) {
        const parsedRules = [];
        for (const rule of draft.limits) {
          const maxStr = String(rule.max ?? "").trim();
          if (!/^(0|[1-9][0-9]{0,18})$/.test(maxStr)) {
            formError.value = t("admin.planDetail.invalidLimitMax");
            isSubmitting.value = false;
            return;
          }
          const item: {
            scope: "account" | "actor";
            window: "minute" | "hour" | "day" | "month";
            meter: "requests" | "credits" | "cost_nanos";
            max: string;
            feature?: string;
          } = {
            scope: rule.scope,
            window: rule.window,
            meter: rule.meter,
            max: maxStr,
          };
          if (rule.feature.trim()) {
            item.feature = rule.feature.trim();
          }
          parsedRules.push(item);
        }
        if (parsedRules.length > 0) {
          limits[code] = parsedRules;
        }
      }
    }

    const intervalCount = Math.max(
      1,
      Math.min(120, Math.round(Number(creditGrantIntervalCount.value) || 1)),
    );

    const success = props.editVersionId
      ? await admin.executeAction(
          "updateVersion",
          [
            "id",
            "creditGrants",
            "trialCreditGrants",
            "limits",
            "entitlements",
            "creditGrantInterval",
            "creditGrantIntervalCount",
            ...(props.planKind === "addon" ? ["requiresBasePlanId"] : []),
          ],
          {
            id: props.editVersionId,
            creditGrants,
            trialCreditGrants,
            limits,
            entitlements,
            creditGrantInterval: creditGrantInterval.value,
            creditGrantIntervalCount: intervalCount,
            ...(props.planKind === "addon"
              ? {
                  requiresBasePlanId:
                    requiresBasePlanId.value === ANY_BASE_PLAN
                      ? null
                      : requiresBasePlanId.value,
                }
              : {}),
          },
        )
      : await admin.executeAction(
          "version",
          [
            "planId",
            "version",
            "creditGrants",
            "trialCreditGrants",
            "limits",
            "entitlements",
            "creditGrantInterval",
            "creditGrantIntervalCount",
            ...(props.planKind === "addon" ? ["requiresBasePlanId"] : []),
          ],
          {
            planId: props.planId,
            version: Number(props.nextVersion),
            creditGrants,
            trialCreditGrants,
            limits,
            entitlements,
            creditGrantInterval: creditGrantInterval.value,
            creditGrantIntervalCount: intervalCount,
            ...(props.planKind === "addon"
              ? {
                  requiresBasePlanId:
                    requiresBasePlanId.value === ANY_BASE_PLAN
                      ? null
                      : requiresBasePlanId.value,
                }
              : {}),
          },
        );

    if (!success) {
      formError.value = admin.error ? t(admin.error) : t("admin.failed");
      isSubmitting.value = false;
      return;
    }

    if (publishImmediately.value) {
      const targetId =
        props.editVersionId ??
        (
          admin.catalog.versions as Array<Record<string, any>> | undefined
        )?.find(
          (v) =>
            v.planId === props.planId &&
            Number(v.version) === Number(props.nextVersion),
        )?.id;
      if (targetId) {
        await admin.executeAction("publish", ["target", "id"], {
          target: "version",
          id: targetId,
        });
      }
    }

    isOpen.value = false;
    emit("success");
  } catch (err: unknown) {
    formError.value = err instanceof Error ? err.message : t("admin.failed");
  } finally {
    isSubmitting.value = false;
  }
}
</script>

<template>
  <AppModal
    v-model:open="isOpen"
    :title="t('admin.planDetail.createVersionTitle', { version: nextVersion })"
    size="lg"
  >
    <form class="space-y-5" @submit.prevent="onSubmit">
      <!-- Accrual interval -->
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <UFormField
          :label="t('admin.fields.creditGrantInterval')"
          :help="t('admin.fieldHelp.creditGrantInterval')"
        >
          <USelect
            v-model="creditGrantInterval"
            :items="intervalOptions"
            value-key="value"
            label-key="label"
            class="w-full"
          />
        </UFormField>

        <UFormField
          :label="t('admin.fields.creditGrantIntervalCount')"
          :help="t('admin.fieldHelp.creditGrantIntervalCount')"
        >
          <AppNumberInput
            v-model="creditGrantIntervalCount"
            :min="1"
            :max="120"
            :step="1"
          />
        </UFormField>
      </div>

      <!-- Add-on base plan requirement -->
      <UFormField
        v-if="planKind === 'addon'"
        :label="t('admin.planDetail.requiresBasePlan')"
        :help="t('admin.planDetail.requiresBasePlanHelp')"
      >
        <USelect
          v-model="requiresBasePlanId"
          :items="basePlanOptions"
          value-key="value"
          label-key="label"
          class="w-full"
        />
      </UFormField>

      <!-- Per-product configuration -->
      <div
        v-for="code in productScope"
        :key="code"
        class="rounded-lg border border-default p-4 space-y-4 bg-muted/10"
      >
        <div
          v-if="productScope.length > 1"
          class="flex items-center gap-2 pb-1 border-b border-default"
        >
          <UIcon name="i-lucide-package" class="size-4 text-primary" />
          <span class="font-semibold text-sm">
            {{ findProductByCode(code)?.name ?? code }}
          </span>
          <span class="text-xs text-muted font-mono">({{ code }})</span>
        </div>

        <template v-if="drafts[code]">
          <!-- Credits -->
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <UFormField
              :label="t('admin.planDetail.creditsPerPeriod')"
              :help="t('admin.planDetail.creditsPerPeriodHelp')"
            >
              <AppNumberInput
                v-model="drafts[code]!.credits"
                :min="0"
                :step="1"
                placeholder="500"
              />
            </UFormField>
            <UFormField
              :label="t('admin.planDetail.trialCredits')"
              :help="t('admin.planDetail.trialCreditsHelp')"
            >
              <AppNumberInput
                v-model="drafts[code]!.trialCredits"
                :min="0"
                :step="1"
                placeholder="0"
              />
            </UFormField>
          </div>

          <!-- Entitlements -->
          <div class="space-y-2.5">
            <div class="flex items-center justify-between gap-2">
              <span class="text-sm font-medium">
                {{ t("admin.planDetail.entitlementsSummary") }}
              </span>
              <UButton
                type="button"
                color="neutral"
                variant="ghost"
                size="xs"
                icon="i-lucide-plus"
                @click="addCustomEntitlement(code)"
              >
                {{ t("admin.planDetail.addCustomEntitlement") }}
              </UButton>
            </div>

            <!-- Known product entitlement keys -->
            <div
              v-if="getEntitlementKeysForProduct(code).length > 0"
              class="grid grid-cols-1 sm:grid-cols-2 gap-3"
            >
              <UFormField
                v-for="ek in getEntitlementKeysForProduct(code)"
                :key="ek.id"
                :label="ek.key"
                :help="ek.description || undefined"
              >
                <USelect
                  v-if="ek.type === 'bool'"
                  v-model="drafts[code]!.knownEntitlements[ek.key]"
                  :items="boolOptions"
                  value-key="value"
                  label-key="label"
                  class="w-full"
                />
                <USelect
                  v-else-if="ek.type === 'enum'"
                  v-model="drafts[code]!.knownEntitlements[ek.key]"
                  :items="getEnumOptions(ek)"
                  value-key="value"
                  label-key="label"
                  class="w-full"
                />
                <UInput
                  v-else
                  v-model="drafts[code]!.knownEntitlements[ek.key]"
                  :type="ek.type === 'int' ? 'number' : 'text'"
                  :placeholder="t('admin.planDetail.entitlementUnset')"
                  class="w-full"
                />
              </UFormField>
            </div>

            <!-- Custom entitlements -->
            <div
              v-if="drafts[code]!.customEntitlements.length > 0"
              class="space-y-2"
            >
              <div
                v-for="(row, idx) in drafts[code]!.customEntitlements"
                :key="idx"
                class="flex items-center gap-2"
              >
                <UInput
                  v-model="row.key"
                  :placeholder="t('admin.planDetail.entitlementKeyPlaceholder')"
                  class="flex-1 font-mono"
                  size="sm"
                />
                <UInput
                  v-model="row.value"
                  :placeholder="
                    t('admin.planDetail.entitlementValuePlaceholder')
                  "
                  class="flex-1 font-mono"
                  size="sm"
                />
                <UButton
                  type="button"
                  color="error"
                  variant="ghost"
                  size="xs"
                  icon="i-lucide-trash-2"
                  @click="removeCustomEntitlement(code, idx)"
                />
              </div>
            </div>

            <p
              v-if="
                getEntitlementKeysForProduct(code).length === 0 &&
                drafts[code]!.customEntitlements.length === 0
              "
              class="text-xs text-muted"
            >
              {{ t("admin.planDetail.noEntitlementKeysHint") }}
            </p>
          </div>

          <!-- Limits -->
          <div class="space-y-2.5 pt-2 border-t border-default">
            <div class="flex items-center justify-between gap-2">
              <span class="text-sm font-medium">
                {{ t("admin.planDetail.limitsSummary") }}
              </span>
              <UButton
                type="button"
                color="neutral"
                variant="ghost"
                size="xs"
                icon="i-lucide-plus"
                @click="addLimitRule(code)"
              >
                {{ t("admin.planDetail.addLimitRule") }}
              </UButton>
            </div>

            <div v-if="drafts[code]!.limits.length > 0" class="space-y-2">
              <div
                v-for="(rule, idx) in drafts[code]!.limits"
                :key="idx"
                class="grid grid-cols-2 sm:grid-cols-12 gap-2 items-center rounded-md border border-default p-2 bg-default"
              >
                <div class="sm:col-span-2">
                  <USelect
                    v-model="rule.scope"
                    :items="scopeOptions"
                    value-key="value"
                    label-key="label"
                    size="xs"
                    class="w-full"
                  />
                </div>
                <div class="sm:col-span-2">
                  <USelect
                    v-model="rule.window"
                    :items="windowOptions"
                    value-key="value"
                    label-key="label"
                    size="xs"
                    class="w-full"
                  />
                </div>
                <div class="sm:col-span-3">
                  <USelect
                    v-model="rule.meter"
                    :items="meterOptions"
                    value-key="value"
                    label-key="label"
                    size="xs"
                    class="w-full"
                  />
                </div>
                <div class="sm:col-span-2">
                  <UInput
                    v-model="rule.max"
                    :placeholder="t('admin.fields.max')"
                    size="xs"
                    class="w-full font-mono"
                  />
                </div>
                <div class="sm:col-span-2">
                  <UInput
                    v-model="rule.feature"
                    :placeholder="t('admin.planDetail.limitFeatureOptional')"
                    size="xs"
                    class="w-full font-mono"
                  />
                </div>
                <div class="sm:col-span-1 flex justify-end">
                  <UButton
                    type="button"
                    color="error"
                    variant="ghost"
                    size="xs"
                    icon="i-lucide-trash-2"
                    @click="removeLimitRule(code, idx)"
                  />
                </div>
              </div>
            </div>
            <p v-else class="text-xs text-muted">
              {{ t("admin.planDetail.noLimitsHint") }}
            </p>
          </div>
        </template>
      </div>

      <!-- Publish immediately -->
      <div class="flex items-center gap-2 pt-1">
        <USwitch v-model="publishImmediately" />
        <span class="text-sm">
          {{ t("admin.planDetail.publishImmediately") }}
        </span>
      </div>

      <UAlert
        v-if="formError"
        color="error"
        variant="subtle"
        :title="formError"
        icon="i-lucide-alert-circle"
      />

      <div class="flex items-center justify-end gap-2 pt-2">
        <UButton
          type="button"
          color="neutral"
          variant="outline"
          :disabled="isSubmitting"
          @click="isOpen = false"
        >
          {{ t("common.cancel") }}
        </UButton>
        <UButton type="submit" color="primary" :loading="isSubmitting">
          {{ editVersionId ? t("common.save") : t("common.create") }}
        </UButton>
      </div>
    </form>
  </AppModal>
</template>
