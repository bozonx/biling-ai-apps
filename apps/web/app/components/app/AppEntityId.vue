<script setup lang="ts">
/** Displays an entity ID with a one-click copy button and an optional code badge. */
defineProps<{
  id: string;
  code?: string;
  label?: string;
}>();

const { t } = useI18n();
</script>

<template>
  <div
    class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-default px-3 py-2 bg-muted/15 text-xs text-muted"
  >
    <div class="flex min-w-0 items-center gap-2">
      <span class="font-medium shrink-0">
        {{ label ?? t("admin.modal.entityId") }}:
      </span>
      <AppCopyValue :value="id" />
    </div>
    <UBadge v-if="code" color="neutral" variant="subtle" size="xs">
      {{ code }}
    </UBadge>
  </div>
</template>
