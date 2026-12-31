<script setup lang="ts">
const { t, locale } = useI18n();
const route = useRoute();
const { productCode, products, productName, productIconUrl } =
  useProductContext();

const iconLoadError = ref(false);
watch(productIconUrl, () => {
  iconLoadError.value = false;
});

const menuItems = computed(() => {
  const productGroup = products.value.map((item) => {
    const avail = availableMilli(item.balanceMilli, item.heldMilli);
    return {
      label: resolveProductDisplay(item, locale.value).title,
      description: formatCredits(avail, locale.value),
      type: "checkbox" as const,
      checked: item.productCode === productCode.value,
      onSelect: () => {
        if (item.productCode === productCode.value) return;
        void navigateTo(switchUserProductPath(route.path, item.productCode));
      },
    };
  });

  return [
    productGroup,
    [
      {
        label: t("nav.products"),
        icon: "i-lucide-grid-2x2",
        to: "/",
      },
    ],
  ];
});
</script>

<template>
  <UDropdownMenu
    v-if="products.length > 1"
    :items="menuItems"
    :content="{ align: 'start' }"
  >
    <UButton
      color="neutral"
      variant="ghost"
      size="sm"
      class="max-w-48 gap-2 px-2 font-semibold text-highlighted"
      :aria-label="t('nav.switchProduct')"
    >
      <img
        v-if="productIconUrl && !iconLoadError"
        :src="productIconUrl"
        :alt="productName"
        class="size-6 shrink-0 rounded-md border border-default object-cover"
        @error="iconLoadError = true"
      />
      <span
        v-else
        class="flex size-6 shrink-0 items-center justify-center rounded-md bg-primary/15 text-xs font-bold text-primary"
      >
        {{ productInitial(productName) }}
      </span>
      <span class="truncate text-sm">{{ productName }}</span>
      <UIcon
        name="i-lucide-chevrons-up-down"
        class="size-3.5 shrink-0 text-muted"
      />
    </UButton>
  </UDropdownMenu>

  <div
    v-else-if="productName"
    class="flex max-w-48 items-center gap-2 rounded-md px-2 py-1 font-semibold text-highlighted"
  >
    <img
      v-if="productIconUrl && !iconLoadError"
      :src="productIconUrl"
      :alt="productName"
      class="size-6 shrink-0 rounded-md border border-default object-cover"
      @error="iconLoadError = true"
    />
    <span
      v-else
      class="flex size-6 shrink-0 items-center justify-center rounded-md bg-primary/15 text-xs font-bold text-primary"
    >
      {{ productInitial(productName) }}
    </span>
    <span class="truncate text-sm">{{ productName }}</span>
  </div>
</template>
