<script setup lang="ts">
export interface BreadcrumbSwitchItem {
  label: string;
  value: string;
  description?: string;
}

const props = defineProps<{
  backTo: string;
  backLabel: string;
  currentLabel: string;
  currentValue?: string;
  switchItems?: BreadcrumbSwitchItem[];
  switchAriaLabel?: string;
}>();

const emit = defineEmits<{
  select: [value: string];
}>();

const canSwitch = computed(() => (props.switchItems?.length ?? 0) > 1);

const dropdownItems = computed(() =>
  (props.switchItems ?? []).map((item) => ({
    label: item.label,
    description: item.description,
    type: "checkbox" as const,
    checked: item.value === props.currentValue,
    onSelect: () => {
      if (item.value !== props.currentValue) {
        emit("select", item.value);
      }
    },
  })),
);
</script>

<template>
  <div class="flex flex-wrap items-center justify-between gap-3">
    <nav
      aria-label="Breadcrumb"
      class="flex items-center gap-1.5 text-sm min-w-0"
    >
      <UButton
        :to="backTo"
        color="neutral"
        variant="ghost"
        size="sm"
        icon="i-lucide-arrow-left"
        class="shrink-0"
      >
        {{ backLabel }}
      </UButton>
      <span class="text-muted shrink-0" aria-hidden="true">/</span>
      <UDropdownMenu
        v-if="canSwitch"
        :items="dropdownItems"
        :content="{ align: 'start' }"
        :ui="{ content: 'max-h-72 overflow-y-auto' }"
      >
        <UButton
          color="neutral"
          variant="ghost"
          size="sm"
          trailing-icon="i-lucide-chevron-down"
          class="font-semibold text-highlighted min-w-0"
          :aria-label="switchAriaLabel || currentLabel"
        >
          <span class="truncate">{{ currentLabel }}</span>
        </UButton>
      </UDropdownMenu>
      <span v-else class="font-semibold text-highlighted truncate px-1.5">
        {{ currentLabel }}
      </span>
      <slot name="current-suffix" />
    </nav>

    <div v-if="$slots.actions" class="flex shrink-0 items-center gap-2">
      <slot name="actions" />
    </div>
  </div>
</template>
