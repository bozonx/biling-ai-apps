<script setup lang="ts">
const { t } = useI18n();
const { productCode, products, productName, appUrl, isProductRoute } =
  useProductContext();

const navItems = computed(() => {
  if (isProductRoute.value && productCode.value) {
    return productNavItems(productCode.value);
  }
  return accountNavItems(products.value.length > 1);
});
</script>

<template>
  <div class="min-h-dvh bg-default">
    <header
      class="sticky top-0 z-20 border-b border-default bg-default/90 backdrop-blur"
    >
      <div class="flex h-14 items-center justify-between gap-2 px-4 sm:px-6">
        <div class="flex min-w-0 items-center gap-2 sm:gap-3">
          <AppLogo />
          <template v-if="isProductRoute">
            <span class="select-none text-dimmed" aria-hidden="true">/</span>
            <AppProductSwitcher />
          </template>
          <nav
            class="hidden items-center gap-1 md:flex md:pl-2"
            :aria-label="t('nav.menu')"
          >
            <AppNavLink v-for="item in navItems" :key="item.to" :item="item" />
          </nav>
        </div>

        <div class="flex shrink-0 items-center gap-2">
          <UButton
            v-if="isProductRoute && appUrl"
            :to="appUrl"
            target="_blank"
            rel="noopener noreferrer"
            color="neutral"
            variant="ghost"
            size="sm"
            trailing-icon="i-lucide-external-link"
            :label="t('nav.openProduct', { product: productName })"
            class="hidden sm:inline-flex"
          />
          <AppUserMenu />
        </div>
      </div>

      <nav
        class="flex items-center gap-1 overflow-x-auto border-t border-default px-4 py-1.5 md:hidden"
        :aria-label="t('nav.menu')"
      >
        <AppNavLink v-for="item in navItems" :key="item.to" :item="item" />
      </nav>
    </header>

    <main class="mx-auto w-full max-w-5xl px-4 py-6 sm:px-6">
      <slot />
    </main>
  </div>
</template>
