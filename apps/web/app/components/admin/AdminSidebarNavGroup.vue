<script setup lang="ts">
import { isAdminNavActive, type AdminNavItem } from "~/utils/admin-navigation";

const props = defineProps<{
  label?: string;
  items?: AdminNavItem[];
  currentPath: string;
  sectionCount?: (sectionKey?: string) => number | null;
}>();

const { t } = useI18n();

function getCount(sectionKey?: string): number | null {
  return props.sectionCount ? props.sectionCount(sectionKey) : null;
}
</script>

<template>
  <div>
    <div
      v-if="label"
      class="px-2.5 pb-1.5 text-[11px] font-medium uppercase tracking-wider text-dimmed"
    >
      {{ label }}
    </div>

    <div class="space-y-0.5">
      <slot />

      <NuxtLink
        v-for="item in items ?? []"
        :key="item.to"
        :to="item.to"
        class="flex items-center gap-2 px-2.5 py-1.5 text-sm rounded-md transition-colors"
        :class="
          isAdminNavActive(currentPath, item.to, item.exact)
            ? 'bg-muted text-default font-medium'
            : 'text-muted hover:bg-muted/50 hover:text-default'
        "
      >
        <UIcon :name="item.icon" class="size-4 shrink-0" />
        <span class="truncate">{{ t(item.labelKey) }}</span>

        <UBadge
          v-if="getCount(item.sectionKey) !== null"
          color="neutral"
          variant="subtle"
          size="xs"
          class="ml-auto"
        >
          {{ getCount(item.sectionKey) }}
        </UBadge>
      </NuxtLink>
    </div>
  </div>
</template>
