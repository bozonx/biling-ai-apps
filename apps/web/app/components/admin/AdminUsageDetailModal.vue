<script setup lang="ts">
const props = defineProps<{
  event: Record<string, any> | null;
}>();

const open = defineModel<boolean>("open", { default: false });

const { t, locale } = useI18n();

const meterEntries = computed(() => {
  const meters = props.event?.meters;
  if (!meters || typeof meters !== "object" || Array.isArray(meters)) {
    return [] as Array<[string, string]>;
  }
  return Object.entries(meters as Record<string, unknown>).map(([k, v]) => [
    k,
    String(v ?? ""),
  ]);
});

const hasRawUsage = computed(() => {
  const raw = props.event?.rawUsage;
  return (
    raw !== null &&
    raw !== undefined &&
    typeof raw === "object" &&
    Object.keys(raw as Record<string, unknown>).length > 0
  );
});

const formattedRawUsage = computed(() =>
  hasRawUsage.value ? JSON.stringify(props.event?.rawUsage, null, 2) : "",
);

function formatNumber(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  const num = Number(value);
  if (!Number.isFinite(num)) return String(value);
  return new Intl.NumberFormat(locale.value).format(num);
}

function formatUsdNanos(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  const num = Number(value);
  if (!Number.isFinite(num)) return String(value);
  const usd = num / 1_000_000_000;
  return `$${usd.toFixed(Math.abs(usd) > 0 && Math.abs(usd) < 0.01 ? 6 : 4)}`;
}
</script>

<template>
  <AppModal
    v-model:open="open"
    :title="t('admin.usageDetail.title')"
    class="max-w-2xl"
  >
    <div v-if="event" class="space-y-4 text-sm">
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <p class="text-xs text-muted">{{ t("admin.usageDetail.eventId") }}</p>
          <p class="font-mono text-xs break-all">{{ event.id }}</p>
        </div>
        <div>
          <p class="text-xs text-muted">{{ t("admin.fields.occurredAt") }}</p>
          <p><AppDateTime :value="event.occurredAt" /></p>
        </div>
        <div>
          <p class="text-xs text-muted">{{ t("admin.fields.accountId") }}</p>
          <p class="font-mono text-xs break-all">{{ event.accountId }}</p>
        </div>
        <div>
          <p class="text-xs text-muted">{{ t("admin.usageDetail.actorId") }}</p>
          <p class="font-mono text-xs break-all">{{ event.actorId || "—" }}</p>
        </div>
        <div>
          <p class="text-xs text-muted">{{ t("admin.fields.provider") }}</p>
          <p>{{ event.provider || "—" }}</p>
        </div>
        <div>
          <p class="text-xs text-muted">{{ t("admin.fields.model") }}</p>
          <p class="font-mono text-xs">{{ event.model || "—" }}</p>
        </div>
        <div>
          <p class="text-xs text-muted">{{ t("admin.fields.status") }}</p>
          <UBadge
            :color="
              event.status === 'ok'
                ? 'success'
                : event.status === 'error'
                  ? 'error'
                  : 'warning'
            "
            variant="subtle"
            size="xs"
            :label="String(event.status ?? '')"
          />
        </div>
        <div>
          <p class="text-xs text-muted">
            {{ t("admin.usageDetail.costSource") }}
          </p>
          <p class="flex items-center gap-2">
            <span>{{ event.costSource || "—" }}</span>
            <UBadge
              v-if="event.byok"
              color="info"
              variant="subtle"
              size="xs"
              :label="t('admin.usageDetail.byok')"
            />
          </p>
        </div>
        <div>
          <p class="text-xs text-muted">{{ t("admin.usageDetail.traceId") }}</p>
          <p class="font-mono text-xs break-all">{{ event.traceId || "—" }}</p>
        </div>
        <div>
          <p class="text-xs text-muted">{{ t("admin.usageDetail.holdId") }}</p>
          <p class="font-mono text-xs break-all">{{ event.holdId || "—" }}</p>
        </div>
        <div>
          <p class="text-xs text-muted">
            {{ t("admin.usageDetail.operationId") }}
          </p>
          <p class="font-mono text-xs break-all">
            {{ event.operationId || "—" }}
          </p>
        </div>
        <div>
          <p class="text-xs text-muted">
            {{ t("admin.fields.creditsChargedMilli") }}
          </p>
          <p class="tabular-nums font-medium">
            {{
              formatCredits(String(event.creditsChargedMilli ?? "0"), locale)
            }}
          </p>
        </div>
        <div>
          <p class="text-xs text-muted">{{ t("admin.fields.costNanos") }}</p>
          <p class="tabular-nums">{{ formatUsdNanos(event.costNanos) }}</p>
        </div>
        <div>
          <p class="text-xs text-muted">{{ t("admin.fields.inputTokens") }}</p>
          <p class="tabular-nums">{{ formatNumber(event.inputTokens) }}</p>
        </div>
        <div>
          <p class="text-xs text-muted">{{ t("admin.fields.outputTokens") }}</p>
          <p class="tabular-nums">{{ formatNumber(event.outputTokens) }}</p>
        </div>
      </div>

      <USeparator />

      <div class="space-y-2">
        <p class="text-xs font-medium text-muted uppercase tracking-wider">
          {{ t("admin.usageDetail.meters") }}
        </p>
        <div
          v-if="meterEntries.length > 0"
          class="grid grid-cols-1 sm:grid-cols-2 gap-2"
        >
          <div
            v-for="[key, value] in meterEntries"
            :key="key"
            class="flex items-center justify-between gap-2 rounded-md border border-default px-3 py-1.5 text-xs"
          >
            <span class="font-mono text-muted">{{ key }}</span>
            <span class="tabular-nums font-medium">{{
              formatNumber(value)
            }}</span>
          </div>
        </div>
        <p v-else class="text-xs text-muted">—</p>
      </div>

      <div v-if="hasRawUsage" class="space-y-2">
        <p class="text-xs font-medium text-muted uppercase tracking-wider">
          {{ t("admin.usageDetail.rawUsage") }}
        </p>
        <pre
          class="rounded-lg bg-muted/40 p-3 text-xs font-mono overflow-x-auto max-h-64 text-default"
          >{{ formattedRawUsage }}</pre>
      </div>
    </div>

    <div class="flex justify-end pt-4">
      <UButton color="neutral" variant="ghost" @click="open = false">
        {{ t("common.close") }}
      </UButton>
    </div>
  </AppModal>
</template>
