<script setup lang="ts">
import { useSortable } from "@dnd-kit/vue/sortable";

const props = defineProps<{
  itemId: string;
  index: number;
  handleLabel: string;
  disabled: boolean;
}>();

const { t } = useI18n();
const element = useTemplateRef<HTMLTableRowElement>("element");
const handle = useTemplateRef<HTMLButtonElement>("handle");
const { isDragSource } = useSortable({
  id: () => props.itemId,
  index: () => props.index,
  disabled: () => props.disabled,
  element,
  handle,
});
</script>

<template>
  <tr ref="element" :class="{ 'opacity-50': isDragSource }">
    <td class="w-px py-2 pl-4">
      <button
        ref="handle"
        type="button"
        class="flex size-7 touch-none cursor-grab items-center justify-center rounded text-muted hover:bg-muted hover:text-default active:cursor-grabbing disabled:cursor-default disabled:opacity-50"
        :aria-label="handleLabel"
        :aria-roledescription="t('common.dragHandle')"
        :title="handleLabel"
        :disabled="disabled"
      >
        <UIcon name="i-lucide-grip-vertical" class="size-4" />
      </button>
    </td>
    <slot />
  </tr>
</template>
