<script setup lang="ts">
type OverPolicyMode = "deny" | "read_only";
type RetentionEventOption = "quota.retention_due" | "quota.over_limit";

const NONE_EVENT_VALUE = "__none__";
const RETENTION_EVENT_VALUES: readonly RetentionEventOption[] = [
  "quota.retention_due",
  "quota.over_limit",
];

interface OverPolicyValue {
  mode: OverPolicyMode;
  graceDays: number;
  retentionEvent?: RetentionEventOption;
}

const modelValue = defineModel<string>({
  default: JSON.stringify({ mode: "deny", graceDays: 0 }, null, 2),
});

const { t } = useI18n();

function isRetentionEventOption(value: unknown): value is RetentionEventOption {
  return (
    typeof value === "string" &&
    (RETENTION_EVENT_VALUES as readonly string[]).includes(value)
  );
}

function parsePolicy(raw: string): OverPolicyValue {
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const mode: OverPolicyMode =
        parsed.mode === "read_only" ? "read_only" : "deny";
      const rawGrace = Number(parsed.graceDays);
      const graceDays =
        Number.isFinite(rawGrace) && rawGrace >= 0 ? Math.floor(rawGrace) : 0;
      const retentionEvent = isRetentionEventOption(parsed.retentionEvent)
        ? parsed.retentionEvent
        : undefined;
      return { mode, graceDays, retentionEvent };
    }
  } catch {
    // Fallback to default policy below.
  }
  return { mode: "deny", graceDays: 0 };
}

const policy = computed(() => parsePolicy(modelValue.value));

const modeOptions = computed(() => [
  {
    value: "deny" as const,
    label: t("admin.quotaOverPolicy.modes.deny"),
  },
  {
    value: "read_only" as const,
    label: t("admin.quotaOverPolicy.modes.read_only"),
  },
]);

const retentionEventOptions = computed(() => [
  {
    value: NONE_EVENT_VALUE,
    label: t("admin.quotaOverPolicy.retentionEventNone"),
  },
  {
    value: "quota.retention_due" as const,
    label: `${t("admin.enums.webhookEvents.quotaRetentionDue")} (quota.retention_due)`,
  },
  {
    value: "quota.over_limit" as const,
    label: `${t("admin.enums.webhookEvents.quotaOverLimit")} (quota.over_limit)`,
  },
]);

function commit(next: OverPolicyValue) {
  const payload: OverPolicyValue = {
    mode: next.mode,
    graceDays: Math.max(0, Math.min(3650, Math.floor(next.graceDays || 0))),
  };
  if (next.retentionEvent) {
    payload.retentionEvent = next.retentionEvent;
  }
  modelValue.value = JSON.stringify(payload, null, 2);
}

function updateMode(value: string) {
  const mode: OverPolicyMode = value === "read_only" ? "read_only" : "deny";
  commit({ ...policy.value, mode });
}

function updateGraceDays(value: number | string | null | undefined) {
  const parsed = Number(value);
  const graceDays =
    Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : 0;
  commit({ ...policy.value, graceDays });
}

function updateRetentionEvent(value: string) {
  commit({
    ...policy.value,
    retentionEvent: isRetentionEventOption(value) ? value : undefined,
  });
}
</script>

<template>
  <div class="space-y-3 rounded-lg border border-default p-3 bg-muted/10">
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <UFormField :label="t('admin.quotaOverPolicy.mode')">
        <USelect
          :model-value="policy.mode"
          :items="modeOptions"
          class="w-full"
          @update:model-value="updateMode"
        />
      </UFormField>

      <UFormField :label="t('admin.quotaOverPolicy.graceDays')">
        <AppNumberInput
          :model-value="policy.graceDays"
          :min="0"
          :max="3650"
          :step="1"
          @update:model-value="updateGraceDays"
        />
      </UFormField>
    </div>

    <UFormField :label="t('admin.quotaOverPolicy.retentionEvent')">
      <USelect
        :model-value="policy.retentionEvent ?? NONE_EVENT_VALUE"
        :items="retentionEventOptions"
        class="w-full"
        @update:model-value="updateRetentionEvent"
      />
    </UFormField>
  </div>
</template>
