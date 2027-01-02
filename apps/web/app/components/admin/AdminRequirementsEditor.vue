<script setup lang="ts">
interface EntitlementKeyItem {
  id?: string;
  productId?: string;
  key: string;
  type: "bool" | "int" | "enum";
  enumValues?: string[];
  description?: string | null;
  deprecatedAt?: string | null;
}

interface RequirementRow {
  key: string;
  value: unknown;
}

const props = defineProps<{
  productId?: string;
}>();

const modelValue = defineModel<string>({ default: "{}" });

const { t } = useI18n();
const admin = useAdminStore();

const mode = ref<"visual" | "json">("visual");

const entitlementKeys = computed<EntitlementKeyItem[]>(() => {
  const list = (admin.catalog.entitlementKeys ?? []) as EntitlementKeyItem[];
  if (!props.productId) return list;
  return list.filter((item) => item.productId === props.productId);
});

const entitlementByKey = computed(() => {
  const map = new Map<string, EntitlementKeyItem>();
  for (const item of entitlementKeys.value) {
    map.set(item.key, item);
  }
  return map;
});

const parsedState = computed<{
  valid: boolean;
  rows: RequirementRow[];
}>(() => {
  const raw = (modelValue.value ?? "").trim();
  if (!raw) {
    return { valid: true, rows: [] };
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { valid: false, rows: [] };
    }
    const rows = Object.entries(parsed as Record<string, unknown>).map(
      ([key, value]) => ({ key, value }),
    );
    return { valid: true, rows };
  } catch {
    return { valid: false, rows: [] };
  }
});

const usedKeys = computed(
  () => new Set(parsedState.value.rows.map((r) => r.key)),
);

const unusedEntitlements = computed(() =>
  entitlementKeys.value.filter(
    (item) => !item.deprecatedAt && !usedKeys.value.has(item.key),
  ),
);

function getDefaultValue(def: EntitlementKeyItem): unknown {
  if (def.type === "bool") return true;
  if (def.type === "int") return 1;
  return def.enumValues?.[0] ?? "";
}

function commitRows(rows: RequirementRow[]) {
  const obj: Record<string, unknown> = {};
  for (const row of rows) {
    obj[row.key] = row.value;
  }
  modelValue.value =
    Object.keys(obj).length > 0 ? JSON.stringify(obj, null, 2) : "{}";
}

function addRequirement() {
  const next = unusedEntitlements.value[0];
  if (!next) return;
  const rows = [
    ...parsedState.value.rows,
    { key: next.key, value: getDefaultValue(next) },
  ];
  commitRows(rows);
}

function removeRequirement(index: number) {
  const rows = parsedState.value.rows.filter((_, idx) => idx !== index);
  commitRows(rows);
}

function updateRowKey(index: number, newKey: string) {
  const def = entitlementByKey.value.get(newKey);
  const rows = parsedState.value.rows.map((row, idx) => {
    if (idx !== index) return row;
    return {
      key: newKey,
      value: def ? getDefaultValue(def) : row.value,
    };
  });
  commitRows(rows);
}

function updateRowValue(index: number, newValue: unknown) {
  const rows = parsedState.value.rows.map((row, idx) =>
    idx === index ? { ...row, value: newValue } : row,
  );
  commitRows(rows);
}

function getKeyOptionsForRow(currentKey: string) {
  return entitlementKeys.value
    .filter(
      (item) =>
        item.key === currentKey ||
        (!item.deprecatedAt && !usedKeys.value.has(item.key)),
    )
    .map((item) => ({
      label: item.key,
      value: item.key,
    }));
}

function getEnumOptions(def: EntitlementKeyItem) {
  return (def.enumValues ?? []).map((val) => ({
    label: val,
    value: val,
  }));
}

function getOperatorLabel(type: EntitlementKeyItem["type"]): string {
  return type === "bool" ? "=" : "≥";
}
</script>

<template>
  <div class="space-y-2.5">
    <div class="flex items-center justify-between gap-2">
      <div
        class="inline-flex rounded-md border border-default bg-muted/30 p-0.5"
      >
        <button
          type="button"
          class="rounded px-2.5 py-1 text-xs font-medium transition-colors"
          :class="
            mode === 'visual'
              ? 'bg-default text-highlighted shadow-xs'
              : 'text-muted hover:text-default'
          "
          @click="mode = 'visual'"
        >
          {{ t("admin.requirementsEditor.visualMode") }}
        </button>
        <button
          type="button"
          class="rounded px-2.5 py-1 text-xs font-medium transition-colors"
          :class="
            mode === 'json'
              ? 'bg-default text-highlighted shadow-xs'
              : 'text-muted hover:text-default'
          "
          @click="mode = 'json'"
        >
          {{ t("admin.requirementsEditor.jsonMode") }}
        </button>
      </div>

      <UButton
        v-if="mode === 'visual' && parsedState.valid"
        size="xs"
        color="neutral"
        variant="soft"
        icon="i-lucide-plus"
        :disabled="unusedEntitlements.length === 0"
        @click="addRequirement"
      >
        {{ t("admin.requirementsEditor.add") }}
      </UButton>
    </div>

    <!-- Visual Mode -->
    <div v-if="mode === 'visual'" class="space-y-2">
      <UAlert
        v-if="!parsedState.valid"
        color="warning"
        variant="subtle"
        icon="i-lucide-alert-triangle"
        :title="t('admin.requirementsEditor.invalidJsonSwitchHint')"
      />

      <template v-else>
        <div
          v-if="parsedState.rows.length === 0"
          class="rounded-lg border border-dashed border-default px-3 py-4 text-center text-xs text-muted"
        >
          <p v-if="entitlementKeys.length > 0">
            {{ t("admin.requirementsEditor.empty") }}
          </p>
          <p v-else>
            {{ t("admin.requirementsEditor.noEntitlements") }}
          </p>
        </div>

        <div v-else class="space-y-2">
          <div
            v-for="(row, idx) in parsedState.rows"
            :key="`${row.key}-${idx}`"
            class="flex items-center gap-2 rounded-lg border border-default bg-muted/20 p-2"
          >
            <template v-if="entitlementByKey.get(row.key)">
              <USelect
                :model-value="row.key"
                :items="getKeyOptionsForRow(row.key)"
                size="sm"
                class="min-w-0 flex-1 font-mono"
                @update:model-value="updateRowKey(idx, String($event))"
              />

              <span
                class="shrink-0 font-mono text-xs text-muted"
                :title="
                  entitlementByKey.get(row.key)?.type === 'bool'
                    ? t('admin.requirementsEditor.operatorExact')
                    : t('admin.requirementsEditor.operatorAtLeast')
                "
              >
                {{ getOperatorLabel(entitlementByKey.get(row.key)!.type) }}
              </span>

              <!-- Bool control -->
              <div
                v-if="entitlementByKey.get(row.key)?.type === 'bool'"
                class="inline-flex shrink-0 rounded-md border border-default bg-muted/30 p-0.5 font-mono text-xs"
                role="group"
              >
                <button
                  type="button"
                  class="rounded px-2.5 py-1 font-medium transition-colors"
                  :class="
                    row.value === true
                      ? 'bg-default text-success shadow-xs'
                      : 'text-muted hover:text-default'
                  "
                  :aria-pressed="row.value === true"
                  @click="updateRowValue(idx, true)"
                >
                  true
                </button>
                <button
                  type="button"
                  class="rounded px-2.5 py-1 font-medium transition-colors"
                  :class="
                    row.value === false
                      ? 'bg-default text-warning shadow-xs'
                      : 'text-muted hover:text-default'
                  "
                  :aria-pressed="row.value === false"
                  @click="updateRowValue(idx, false)"
                >
                  false
                </button>
              </div>

              <!-- Int control -->
              <UInput
                v-else-if="entitlementByKey.get(row.key)?.type === 'int'"
                type="number"
                size="sm"
                step="1"
                class="w-28 shrink-0 font-mono"
                :model-value="
                  typeof row.value === 'number'
                    ? row.value
                    : Number(row.value || 0)
                "
                @update:model-value="updateRowValue(idx, Number($event))"
              />

              <!-- Enum control -->
              <USelect
                v-else
                :model-value="String(row.value ?? '')"
                :items="getEnumOptions(entitlementByKey.get(row.key)!)"
                size="sm"
                class="w-36 shrink-0 font-mono"
                @update:model-value="updateRowValue(idx, String($event))"
              />
            </template>

            <!-- Unknown key fallback -->
            <template v-else>
              <div class="flex min-w-0 flex-1 items-center gap-2">
                <UBadge color="warning" variant="subtle" size="xs">
                  {{ t("admin.requirementsEditor.unknownKey") }}
                </UBadge>
                <span class="truncate font-mono text-xs">
                  {{ row.key }}: {{ JSON.stringify(row.value) }}
                </span>
              </div>
            </template>

            <UButton
              color="neutral"
              variant="ghost"
              size="xs"
              icon="i-lucide-trash-2"
              :aria-label="t('common.delete')"
              @click="removeRequirement(idx)"
            />
          </div>
        </div>
      </template>
    </div>

    <!-- JSON Mode -->
    <AppJsonTextarea v-else v-model="modelValue" :template="{}" />
  </div>
</template>
