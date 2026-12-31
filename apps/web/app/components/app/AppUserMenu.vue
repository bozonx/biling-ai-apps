<script setup lang="ts">
defineProps<{ compact?: boolean }>();
const { t } = useI18n();
const auth = useAuthStore();

const label = computed(() => {
  if (auth.account?.displayName) return auth.account.displayName;
  return auth.method === "dev" ? t("auth.devAccount") : t("auth.account");
});

const hasMultipleProducts = computed(
  () => (auth.account?.products?.length ?? 0) > 1,
);

const items = computed(() => {
  const mainGroup = [];
  if (hasMultipleProducts.value) {
    mainGroup.push({
      label: t("nav.products"),
      icon: "i-lucide-grid-2x2",
      to: "/",
    });
  }
  mainGroup.push(
    {
      label: t("nav.billing"),
      icon: "i-lucide-credit-card",
      to: "/account/billing",
    },
    {
      label: t("nav.settings"),
      icon: "i-lucide-settings",
      to: "/account/settings",
    },
  );
  return [
    mainGroup,
    [
      {
        label: t("auth.signOut"),
        icon: "i-lucide-log-out",
        color: "error" as const,
        onSelect: () => {
          void auth.signOut();
        },
      },
    ],
  ];
});
</script>

<template>
  <UDropdownMenu :items="items" :content="{ align: 'end' }">
    <UButton
      color="neutral"
      variant="ghost"
      size="sm"
      class="flex items-center gap-2"
      :aria-label="label"
    >
      <UAvatar icon="i-lucide-user" size="xs" />
      <span v-if="!compact" class="hidden max-w-40 truncate text-sm sm:inline">
        {{ label }}
      </span>
      <UIcon
        v-if="!compact"
        name="i-lucide-chevron-down"
        class="hidden size-3.5 text-muted sm:inline"
      />
    </UButton>
  </UDropdownMenu>
</template>
