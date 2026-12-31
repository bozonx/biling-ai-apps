<script setup lang="ts">
/** A monospace value with a copy-to-clipboard button. */
const props = withDefaults(
  defineProps<{
    value: string;
    display?: string;
    iconOnly?: boolean;
  }>(),
  {
    display: undefined,
    iconOnly: false,
  },
);
const { t } = useI18n();
const toast = useToast();

async function copy() {
  try {
    await navigator.clipboard.writeText(props.value);
    toast.add({
      title: t("common.copied"),
      color: "success",
      icon: "i-lucide-check",
    });
  } catch {
    toast.add({ title: t("errors.COPY_FAILED"), color: "error" });
  }
}
</script>

<template>
  <span class="inline-flex min-w-0 items-center gap-1">
    <code v-if="!iconOnly" class="truncate font-mono text-xs text-default">
      {{ display ?? value }}
    </code>
    <UButton
      icon="i-lucide-copy"
      size="xs"
      color="neutral"
      variant="ghost"
      class="text-muted hover:text-default shrink-0"
      :aria-label="t('common.copy')"
      :title="t('common.copy')"
      @click.stop="copy"
    />
  </span>
</template>
