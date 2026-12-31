<script setup lang="ts">
interface EntitlementKeyItem {
  productId?: string;
  key: string;
  type: "bool" | "int" | "enum";
}

interface RequirementEntry {
  key: string;
  operator: string;
  valueLabel: string;
  color: "success" | "warning" | "info" | "neutral";
  title?: string;
}

const props = defineProps<{
  requires?: unknown;
  productId?: string;
}>();

const { t } = useI18n();
const admin = useAdminStore();

const entitlementByKey = computed(() => {
  const list = (admin.catalog.entitlementKeys ?? []) as EntitlementKeyItem[];
  const map = new Map<string, EntitlementKeyItem>();
  for (const item of list) {
    if (props.productId && item.productId !== props.productId) continue;
    map.set(item.key, item);
  }
  return map;
});

const entries = computed<RequirementEntry[]>(() => {
  const raw = props.requires;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return [];
  }

  return Object.entries(raw as Record<string, unknown>).map(([key, value]) => {
    const def = entitlementByKey.value.get(key);
    if (def?.type === "bool" || typeof value === "boolean") {
      return {
        key,
        operator: "=",
        valueLabel: String(value),
        color: value === true ? "success" : "warning",
        title: t("admin.requirementsEditor.operatorExact"),
      };
    }

    if (def?.type === "int" || def?.type === "enum") {
      return {
        key,
        operator: "≥",
        valueLabel: String(value),
        color: "info",
        title: t("admin.requirementsEditor.operatorAtLeast"),
      };
    }

    return {
      key,
      operator: "=",
      valueLabel: typeof value === "string" ? value : JSON.stringify(value),
      color: "neutral",
      title: t("admin.requirementsEditor.unknownKey"),
    };
  });
});
</script>

<template>
  <div class="flex flex-wrap items-center gap-1.5">
    <UBadge
      v-for="entry in entries"
      :key="entry.key"
      :color="entry.color"
      variant="subtle"
      size="sm"
      :title="entry.title"
      class="font-mono"
    >
      <span>{{ entry.key }}</span>
      <span class="mx-1 opacity-70">{{ entry.operator }}</span>
      <span>{{ entry.valueLabel }}</span>
    </UBadge>
  </div>
</template>
