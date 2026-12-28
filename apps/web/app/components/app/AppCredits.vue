<script setup lang="ts">
/** Renders a milli-credit amount in the current locale with muted fractional digits. */
const props = defineProps<{
  milli: string | null | undefined;
  signed?: boolean;
}>();
const { locale } = useI18n();

const parts = computed(() =>
  props.milli == null
    ? null
    : splitCredits(props.milli, locale.value, { signed: props.signed }),
);

const colorClass = computed(() => {
  if (!props.signed || props.milli == null) return "";
  const val = BigInt(props.milli);
  if (val > 0n) return "text-success";
  if (val < 0n) return "text-default";
  return "text-muted";
});
</script>

<template>
  <span class="inline-flex items-baseline tabular-nums" :class="colorClass">
    <template v-if="parts">
      <span>{{ parts.sign }}{{ parts.whole }}</span>
      <span v-if="parts.fraction" class="text-[0.8em] opacity-60"
        >{{ parts.separator }}{{ parts.fraction }}</span
      >
    </template>
    <template v-else>—</template>
  </span>
</template>
