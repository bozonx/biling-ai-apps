<script setup lang="ts">
import { type limitRuleSchema, planLimitsSchema } from "@billing/contracts";
import type { z } from "zod";

type PlanLimit = z.infer<typeof limitRuleSchema>;

interface LimitRuleRow {
  scope: "account" | "actor";
  window: "minute" | "hour" | "day" | "week" | "month" | "year";
  mode: "legacy" | "calendar" | "subscription" | "session";
  count: number;
  id: string;
  resetWith: string;
  appliesTo: "all" | "subscription";
  usePurchased: boolean;
  meter: "requests" | "credits" | "cost_nanos";
  max: string;
  feature: string;
}

interface ProductVersionDraft {
  credits: number | undefined;
  trialCredits: number | undefined;
  knownEntitlements: Record<string, string>;
  limits: LimitRuleRow[];
}

const props = defineProps<{
  planId: string;
  planKind?: string;
  productScope: string[];
  nextVersion: number;
  editVersionId?: string | null;
  editVersionNumber?: number | null;
  initialData?: Record<string, any> | null;
}>();

const emit = defineEmits<{
  (e: "success"): void;
}>();

const isOpen = defineModel<boolean>("open", { default: false });
const { t } = useI18n();
const admin = useAdminStore();

const isSubmitting = ref(false);
const formError = ref("");
const publishImmediately = ref(false);

const ANY_BASE_PLAN = "__any__";
const ALL_FEATURES = "__all__";
const creditGrantInterval = ref<"day" | "week" | "month" | "year">("month");
const creditGrantIntervalCount = ref<number>(1);
const continuousCreditGrants = ref(false);
const requiresBasePlanId = ref<string>(ANY_BASE_PLAN);
const drafts = reactive<Record<string, ProductVersionDraft>>({});

const isBundle = computed(() => props.productScope.length > 1);
const isAddon = computed(() => props.planKind === "addon");

const modalTitle = computed(() =>
  props.editVersionId
    ? t("admin.planDetail.editVersionTitle", {
        version: props.editVersionNumber ?? props.nextVersion,
      })
    : t("admin.planDetail.createVersionTitle", {
        version: props.nextVersion,
      }),
);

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
    label: t(localeKeyFor(adminValues, val)),
  })),
);

const scopeOptions = computed(() => [
  { value: "account", label: t("admin.planDetail.limitScopes.account") },
  { value: "actor", label: t("admin.planDetail.limitScopes.actor") },
]);

const windowOptions = computed(() =>
  (["minute", "hour", "day", "week", "month", "year"] as const).map((val) => ({
    value: val,
    label: t(localeKeyFor(adminValues, val)),
  })),
);
const limitModes = computed(() => [
  { value: "legacy", label: t("admin.planDetail.limitModes.legacy") },
  { value: "calendar", label: t("admin.planDetail.limitModes.calendar") },
  {
    value: "subscription",
    label: t("admin.planDetail.limitModes.subscription"),
  },
  { value: "session", label: t("admin.planDetail.limitModes.session") },
]);
const limitFunding = computed(() => [
  { value: "all", label: t("admin.planDetail.limitFunding.all") },
  {
    value: "subscription",
    label: t("admin.planDetail.limitFunding.subscription"),
  },
]);
const meterOptions = computed(() =>
  (["requests", "credits", "cost_nanos"] as const).map((val) => ({
    value: val,
    label: t(localeKeyFor(limitMeters, val)),
  })),
);

const boolOptions = computed(() => [
  { value: "__unset__", label: t("admin.planDetail.entitlementUnset") },
  { value: "true", label: t("admin.enums.true") },
  { value: "false", label: t("admin.enums.false") },
]);

const accrualSummary = computed(() => {
  const n = Math.max(
    1,
    Math.min(120, Math.round(Number(creditGrantIntervalCount.value) || 1)),
  );
  if (n === 1) {
    switch (creditGrantInterval.value) {
      case "day":
        return t("admin.planDetail.accrualEveryOne.day");
      case "week":
        return t("admin.planDetail.accrualEveryOne.week");
      case "month":
        return t("admin.planDetail.accrualEveryOne.month");
      case "year":
        return t("admin.planDetail.accrualEveryOne.year");
    }
  }
  switch (creditGrantInterval.value) {
    case "day":
      return t("admin.planDetail.accrualEveryN.day", { count: n });
    case "week":
      return t("admin.planDetail.accrualEveryN.week", { count: n });
    case "month":
      return t("admin.planDetail.accrualEveryN.month", { count: n });
    case "year":
      return t("admin.planDetail.accrualEveryN.year", { count: n });
  }
});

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
  const previous = props.initialData?.entitlements?.[code] ?? {};
  return list.filter(
    (ek) =>
      ek.productId === product.id && (!ek.deprecatedAt || ek.key in previous),
  );
}

function getFeatureOptionsForProduct(code: string, currentValue?: string) {
  const product = findProductByCode(code);
  const features = (admin.catalog.features ?? []) as Array<Record<string, any>>;
  const productFeatures = product?.id
    ? features.filter((f) => f.productId === product.id)
    : [];
  const options = [
    { value: ALL_FEATURES, label: t("admin.planDetail.limitAllFeatures") },
    ...productFeatures.map((f) => ({
      value: String(f.key),
      label: String(f.key),
    })),
  ];
  if (
    currentValue &&
    currentValue !== ALL_FEATURES &&
    !options.some((o) => o.value === currentValue)
  ) {
    options.push({ value: currentValue, label: currentValue });
  }
  return options;
}

function getEnumOptions(ek: Record<string, any>) {
  const vals = Array.isArray(ek.enumValues) ? ek.enumValues : [];
  return [
    { value: "__unset__", label: t("admin.planDetail.entitlementUnset") },
    ...vals.map((v: unknown) => ({ value: String(v), label: String(v) })),
  ];
}

function fromRawLimitMax(meter: LimitRuleRow["meter"], raw: unknown): string {
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) return "100";
  if (meter === "credits") return String(num / 1000);
  if (meter === "cost_nanos") return String(num / 1_000_000_000);
  return String(raw ?? "100");
}

function toRawLimitMax(
  meter: LimitRuleRow["meter"],
  display: string,
): string | null {
  const trimmed = display.trim().replace(",", ".");
  if (!trimmed) return null;
  if (meter === "requests") {
    return /^(0|[1-9][0-9]{0,18})$/.test(trimmed) ? trimmed : null;
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0) return null;
  const multiplier = meter === "credits" ? 1000 : 1_000_000_000;
  const scaled = Math.round(num * multiplier);
  if (!Number.isSafeInteger(scaled) || scaled < 0) return null;
  return String(scaled);
}

function limitUnitLabel(meter: LimitRuleRow["meter"]): string {
  if (meter === "credits") return t("admin.planDetail.limitUnits.credits");
  if (meter === "cost_nanos")
    return t("admin.planDetail.limitUnits.cost_nanos");
  return t("admin.planDetail.limitUnits.requests");
}

function buildProductDraft(
  code: string,
  src: Record<string, any> | null,
): ProductVersionDraft {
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
  const knownEntitlements: Record<string, string> = {};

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

  const parsedLimits = planLimitsSchema.safeParse({
    [code]: srcLimits[code] ?? [],
  });
  const productLimits: LimitRuleRow[] = parsedLimits.success
    ? (parsedLimits.data[code] ?? []).map((rule) => {
        const meter = rule.meter;
        return {
          scope: (rule.scope as "account" | "actor") || "account",
          window:
            typeof rule.window === "object"
              ? rule.window.interval
              : rule.window,
          mode: typeof rule.window === "object" ? rule.window.type : "legacy",
          count: typeof rule.window === "object" ? rule.window.count : 1,
          id: rule.id ?? "",
          resetWith: rule.resetWith ?? "",
          appliesTo: rule.appliesTo ?? "all",
          usePurchased: rule.onExhausted === "use_purchased",
          meter,
          max: fromRawLimitMax(meter, rule.max),
          feature: rule.feature ? String(rule.feature) : ALL_FEATURES,
        };
      })
    : [];

  return {
    credits: Number.isFinite(credits) ? credits : undefined,
    trialCredits: Number.isFinite(trialCredits) ? trialCredits : undefined,
    knownEntitlements,
    limits: productLimits,
  };
}

function getSourceVersionForPlan(planId: string): Record<string, any> | null {
  const versions = (
    (admin.catalog.versions ?? []) as Array<Record<string, any>>
  ).filter((v) => v.planId === planId && !v.revokedAt);
  if (!versions.length) return null;

  const now = Date.now();
  const active = versions
    .filter((v) => {
      if (!v.publishedAt) return false;
      const from = v.effectiveFrom ? new Date(v.effectiveFrom).getTime() : 0;
      const to = v.effectiveTo ? new Date(v.effectiveTo).getTime() : Infinity;
      return from <= now && to > now;
    })
    .sort((a, b) => {
      const diff =
        new Date(b.effectiveFrom).getTime() -
        new Date(a.effectiveFrom).getTime();
      if (diff !== 0) return diff;
      return Number(b.version) - Number(a.version);
    });
  if (active.length > 0) return active[0] ?? null;

  return (
    versions.sort((a, b) => Number(b.version) - Number(a.version))[0] ?? null
  );
}

function getPlanTemplateOptions(code: string) {
  const plans = (admin.catalog.plans ?? []) as Array<Record<string, any>>;
  const options: Array<{ label: string; value: string }> = [];
  for (const p of plans) {
    if (
      p.kind === "bundle" ||
      p.id === props.planId ||
      !Array.isArray(p.productScope) ||
      !p.productScope.includes(code)
    ) {
      continue;
    }
    const ver = getSourceVersionForPlan(String(p.id));
    if (!ver?.id) continue;
    options.push({
      label: `${p.name} (${p.code}) · v${ver.version}`,
      value: String(ver.id),
    });
  }
  return options;
}

function applyProductFromPlanVersion(code: string, versionId: string) {
  if (!versionId) return;
  const versions = (admin.catalog.versions ?? []) as Array<Record<string, any>>;
  const sourceVersion = versions.find((v) => String(v.id) === versionId);
  if (!sourceVersion) return;
  drafts[code] = buildProductDraft(code, sourceVersion);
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
  continuousCreditGrants.value = src?.continuousCreditGrants === true;
  requiresBasePlanId.value = src?.requiresBasePlanId
    ? String(src.requiresBasePlanId)
    : ANY_BASE_PLAN;

  for (const code of props.productScope) {
    drafts[code] = buildProductDraft(code, src);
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

function addLimitRule(code: string) {
  drafts[code]?.limits.push({
    scope: "account",
    window: "day",
    mode: "legacy",
    count: 1,
    id: "",
    resetWith: "",
    appliesTo: "all",
    usePurchased: false,
    meter: "requests",
    max: "100",
    feature: ALL_FEATURES,
  });
}

function removeLimitRule(code: string, idx: number) {
  drafts[code]?.limits.splice(idx, 1);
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
    const limits: Record<string, PlanLimit[]> = {};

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

      if (!isAddon.value) {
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

        if (Object.keys(productEnts).length > 0) {
          entitlements[code] = productEnts;
        }

        if (draft.limits.length > 0) {
          const parsedRules = [];
          const seenKeys = new Set<string>();
          for (const rule of draft.limits) {
            const rawMax = toRawLimitMax(rule.meter, String(rule.max ?? ""));
            if (rawMax === null) {
              formError.value = t("admin.planDetail.invalidLimitMax");
              isSubmitting.value = false;
              return;
            }
            const featureKey =
              rule.feature && rule.feature !== ALL_FEATURES
                ? rule.feature.trim()
                : undefined;
            const window =
              rule.mode === "legacy" && rule.window !== "year"
                ? rule.window
                : {
                    type:
                      rule.mode === "legacy"
                        ? ("calendar" as const)
                        : rule.mode,
                    interval: rule.window,
                    count: rule.mode === "legacy" ? 1 : rule.count,
                  };
            const item: PlanLimit = {
              scope: rule.scope,
              window,
              meter: rule.meter,
              max: rawMax,
              ...(featureKey ? { feature: featureKey } : {}),
              ...(rule.id.trim() ? { id: rule.id.trim() } : {}),
              ...(rule.mode === "session" && rule.resetWith.trim()
                ? { resetWith: rule.resetWith.trim() }
                : {}),
              ...(rule.appliesTo === "subscription"
                ? {
                    appliesTo: "subscription",
                    onExhausted: rule.usePurchased ? "use_purchased" : "block",
                  }
                : {}),
            };
            const dedupKey = JSON.stringify([
              item.scope,
              item.id ?? item.window,
              item.meter,
              item.feature ?? null,
              item.appliesTo ?? "all",
            ]);
            if (seenKeys.has(dedupKey)) {
              formError.value = t("admin.planDetail.duplicateLimitRule");
              return;
            }
            seenKeys.add(dedupKey);
            parsedRules.push(item);
          }
          if (parsedRules.length > 0) {
            limits[code] = parsedRules;
          }
        }
      }
    }

    if (!planLimitsSchema.safeParse(limits).success) {
      formError.value = t("admin.planDetail.invalidLimitWindow");
      return;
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
            "continuousCreditGrants",
            ...(isAddon.value ? ["requiresBasePlanId"] : []),
          ],
          {
            id: props.editVersionId,
            creditGrants,
            trialCreditGrants,
            limits,
            entitlements,
            creditGrantInterval: creditGrantInterval.value,
            creditGrantIntervalCount: intervalCount,
            continuousCreditGrants: continuousCreditGrants.value,
            ...(isAddon.value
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
            "continuousCreditGrants",
            ...(isAddon.value ? ["requiresBasePlanId"] : []),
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
            continuousCreditGrants: continuousCreditGrants.value,
            ...(isAddon.value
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
        const published = await admin.executeAction(
          "publish",
          ["target", "id"],
          {
            target: "version",
            id: targetId,
          },
        );
        if (!published) {
          formError.value = admin.error ? t(admin.error) : t("admin.failed");
          isSubmitting.value = false;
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
  <AppModal v-model:open="isOpen" :title="modalTitle" size="xl">
    <form id="plan-version-form" class="space-y-5" @submit.prevent="onSubmit">
      <!-- Accrual schedule -->
      <div class="rounded-lg border border-default bg-muted/10 p-3.5 space-y-3">
        <div class="flex items-center justify-between gap-2">
          <span class="text-sm font-medium">
            {{ t("admin.planDetail.accrualSchedule") }}
          </span>
          <UBadge color="primary" variant="subtle" size="sm">
            {{ accrualSummary }}
          </UBadge>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <UFormField :required="!editVersionId">
            <template #label>
              <span class="inline-flex items-center gap-1.5">
                <span>{{ t("admin.fields.creditGrantInterval") }}</span>
                <CommonInfoTooltip
                  :text="t('admin.fieldHints.creditGrantInterval')"
                  wide
                />
              </span>
            </template>
            <USelect
              v-model="creditGrantInterval"
              :items="intervalOptions"
              value-key="value"
              label-key="label"
              class="w-full"
            />
          </UFormField>

          <UFormField :required="!editVersionId">
            <template #label>
              <span class="inline-flex items-center gap-1.5">
                <span>{{ t("admin.fields.creditGrantIntervalCount") }}</span>
                <CommonInfoTooltip
                  :text="t('admin.fieldHints.creditGrantIntervalCount')"
                  wide
                />
              </span>
            </template>
            <AppNumberInput
              v-model="creditGrantIntervalCount"
              :min="1"
              :max="120"
              :step="1"
            />
          </UFormField>
        </div>
      </div>

      <UCheckbox
        v-model="continuousCreditGrants"
        :label="t('admin.planDetail.continuousCreditGrants')"
        :description="t('admin.planDetail.continuousCreditGrantsHint')"
      />

      <!-- Add-on base plan requirement -->
      <UFormField v-if="isAddon">
        <template #label>
          <span class="inline-flex items-center gap-1.5">
            <span>{{ t("admin.planDetail.requiresBasePlan") }}</span>
            <CommonInfoTooltip
              :text="t('admin.planDetail.requiresBasePlanHelp')"
              wide
            />
          </span>
        </template>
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
        :class="
          isBundle
            ? 'rounded-lg border border-default p-4 space-y-4 bg-muted/10'
            : 'space-y-5'
        "
      >
        <div
          v-if="isBundle"
          class="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-default"
        >
          <div class="flex items-center gap-2 min-w-0">
            <UIcon
              name="i-lucide-package"
              class="size-4 text-primary shrink-0"
            />
            <span class="font-semibold text-sm truncate">
              {{ findProductByCode(code)?.name ?? code }}
            </span>
            <span class="text-xs text-muted font-mono">({{ code }})</span>
          </div>

          <USelect
            v-if="getPlanTemplateOptions(code).length > 0"
            model-value=""
            :items="getPlanTemplateOptions(code)"
            value-key="value"
            label-key="label"
            :placeholder="t('admin.planDetail.fillFromPlan')"
            size="xs"
            class="w-56"
            @update:model-value="
              (val) => applyProductFromPlanVersion(code, String(val || ''))
            "
          />
        </div>

        <template v-if="drafts[code]">
          <!-- Credits -->
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <UFormField>
              <template #label>
                <span class="inline-flex items-center gap-1.5">
                  <span>{{ t("admin.planDetail.creditsPerPeriod") }}</span>
                  <CommonInfoTooltip
                    :text="t('admin.planDetail.creditsPerPeriodHelp')"
                    wide
                  />
                </span>
              </template>
              <AppNumberInput
                v-model="drafts[code]!.credits"
                :min="0"
                :step="1"
                placeholder="500"
              />
            </UFormField>
            <UFormField>
              <template #label>
                <span class="inline-flex items-center gap-1.5">
                  <span>{{ t("admin.planDetail.trialCredits") }}</span>
                  <CommonInfoTooltip
                    :text="t('admin.planDetail.trialCreditsHelp')"
                    wide
                  />
                </span>
              </template>
              <AppNumberInput
                v-model="drafts[code]!.trialCredits"
                :min="0"
                :step="1"
                placeholder="0"
              />
            </UFormField>
          </div>

          <UAlert
            v-if="isAddon"
            color="neutral"
            variant="subtle"
            icon="i-lucide-info"
            :description="t('admin.planDetail.addonCreditsOnlyHint')"
          />

          <template v-else>
            <!-- Entitlements -->
            <div class="space-y-3 pt-3 border-t border-default">
              <div class="flex items-center justify-between gap-2">
                <span class="text-sm font-medium">
                  {{ t("admin.planDetail.entitlementsSummary") }}
                </span>
                <NuxtLink
                  v-if="findProductByCode(code)?.id"
                  :to="`/admin/products/${findProductByCode(code)!.id}/entitlements`"
                  class="text-xs text-primary hover:underline inline-flex items-center gap-1"
                  @click="isOpen = false"
                >
                  <span>{{ t("admin.planDetail.manageEntitlementKeys") }}</span>
                  <UIcon name="i-lucide-external-link" class="size-3" />
                </NuxtLink>
              </div>

              <!-- Known product entitlement keys -->
              <div
                v-if="getEntitlementKeysForProduct(code).length > 0"
                class="grid grid-cols-1 sm:grid-cols-2 gap-4"
              >
                <UFormField
                  v-for="ek in getEntitlementKeysForProduct(code)"
                  :key="ek.id"
                >
                  <template #label>
                    <span class="inline-flex items-center gap-1.5">
                      <span class="font-mono text-xs">{{ ek.key }}</span>
                      <CommonInfoTooltip
                        v-if="ek.description"
                        :text="String(ek.description)"
                        wide
                      />
                    </span>
                  </template>
                  <div
                    v-if="ek.type === 'bool'"
                    class="grid grid-cols-3 rounded-md border border-default bg-muted/20 p-0.5 gap-0.5"
                    role="radiogroup"
                  >
                    <button
                      v-for="opt in boolOptions"
                      :key="opt.value"
                      type="button"
                      role="radio"
                      :aria-checked="
                        drafts[code]!.knownEntitlements[ek.key] === opt.value
                      "
                      class="px-2 py-1.5 text-xs font-medium rounded transition-colors cursor-pointer"
                      :class="
                        drafts[code]!.knownEntitlements[ek.key] === opt.value
                          ? opt.value === 'true'
                            ? 'bg-success/15 text-success ring-1 ring-success/30'
                            : opt.value === 'false'
                              ? 'bg-error/15 text-error ring-1 ring-error/30'
                              : 'bg-default text-highlighted shadow-xs ring-1 ring-default'
                          : 'text-muted hover:text-default'
                      "
                      @click="
                        drafts[code]!.knownEntitlements[ek.key] = opt.value
                      "
                    >
                      {{ opt.label }}
                    </button>
                  </div>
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

              <p v-else class="text-xs text-muted">
                {{ t("admin.planDetail.noEntitlementKeysHint") }}
              </p>
            </div>

            <!-- Limits -->
            <div class="space-y-3 pt-3 border-t border-default">
              <div class="flex items-center justify-between gap-2">
                <span
                  class="inline-flex items-center gap-1.5 text-sm font-medium"
                >
                  <span>{{ t("admin.planDetail.limitsSummary") }}</span>
                  <CommonInfoTooltip
                    :text="t('admin.planDetail.limitsHelp')"
                    wide
                  />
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
                  class="hidden sm:grid sm:grid-cols-12 gap-2 px-2 text-xs font-medium text-muted"
                >
                  <span class="col-span-2">{{
                    t("admin.planDetail.limitScopeColumn")
                  }}</span>
                  <span class="col-span-2">{{ t("admin.fields.window") }}</span>
                  <span class="col-span-2">{{ t("admin.fields.meter") }}</span>
                  <span class="col-span-3">{{ t("admin.fields.max") }}</span>
                  <span class="col-span-2">{{
                    t("admin.planDetail.limitFeatureColumn")
                  }}</span>
                  <span class="col-span-1" />
                </div>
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
                      :items="
                        rule.mode === 'legacy'
                          ? windowOptions.filter(
                              (option) => option.value !== 'year',
                            )
                          : windowOptions
                      "
                      value-key="value"
                      label-key="label"
                      size="xs"
                      class="w-full"
                    />
                  </div>
                  <div class="sm:col-span-2">
                    <USelect
                      v-model="rule.meter"
                      :items="meterOptions"
                      value-key="value"
                      label-key="label"
                      size="xs"
                      class="w-full"
                    />
                  </div>
                  <div class="sm:col-span-3 flex items-center gap-1.5">
                    <UInput
                      v-model="rule.max"
                      :placeholder="t('admin.fields.max')"
                      size="xs"
                      class="flex-1 font-mono"
                    />
                    <span class="text-xs text-muted whitespace-nowrap shrink-0">
                      {{ limitUnitLabel(rule.meter) }}
                    </span>
                  </div>
                  <div class="sm:col-span-2">
                    <USelect
                      v-model="rule.feature"
                      :items="getFeatureOptionsForProduct(code, rule.feature)"
                      value-key="value"
                      label-key="label"
                      size="xs"
                      class="w-full"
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
                  <div
                    class="col-span-full grid grid-cols-2 sm:grid-cols-4 gap-2"
                  >
                    <UFormField :label="t('admin.planDetail.limitMode')">
                      <USelect
                        v-model="rule.mode"
                        :items="limitModes"
                        class="w-full"
                      />
                    </UFormField>
                    <UFormField
                      v-if="rule.mode !== 'legacy'"
                      :label="t('admin.fields.creditGrantIntervalCount')"
                    >
                      <AppNumberInput
                        v-model="rule.count"
                        :min="1"
                        :max="120"
                        :step="1"
                      />
                    </UFormField>
                    <UFormField :label="t('admin.planDetail.limitId')">
                      <UInput v-model="rule.id" class="w-full" />
                    </UFormField>
                    <UFormField
                      v-if="rule.mode === 'session'"
                      :label="t('admin.planDetail.limitResetWith')"
                    >
                      <UInput v-model="rule.resetWith" class="w-full" />
                    </UFormField>
                    <UFormField :label="t('admin.planDetail.limitAppliesTo')">
                      <USelect
                        v-model="rule.appliesTo"
                        :items="limitFunding"
                        class="w-full"
                      />
                    </UFormField>
                    <UCheckbox
                      v-if="rule.appliesTo === 'subscription'"
                      v-model="rule.usePurchased"
                      :label="t('admin.planDetail.limitUsePurchased')"
                    />
                  </div>
                </div>
              </div>
              <p v-else class="text-xs text-muted">
                {{ t("admin.planDetail.noLimitsHint") }}
              </p>
            </div>
          </template>
        </template>
      </div>

      <!-- Publish immediately -->
      <div class="flex items-center gap-2 pt-2 border-t border-default">
        <USwitch v-model="publishImmediately" />
        <span class="text-sm">
          {{
            editVersionId
              ? t("admin.planDetail.publishAfterSave")
              : t("admin.planDetail.publishImmediately")
          }}
        </span>
      </div>

      <UAlert
        v-if="formError"
        color="error"
        variant="subtle"
        :title="formError"
        icon="i-lucide-alert-circle"
      />
    </form>

    <template #footer>
      <div class="flex items-center justify-end gap-2 w-full">
        <UButton
          type="button"
          color="neutral"
          variant="outline"
          :disabled="isSubmitting"
          @click="isOpen = false"
        >
          {{ t("common.cancel") }}
        </UButton>
        <UButton
          type="submit"
          form="plan-version-form"
          color="primary"
          :loading="isSubmitting"
        >
          {{ editVersionId ? t("common.save") : t("common.create") }}
        </UButton>
      </div>
    </template>
  </AppModal>
</template>
