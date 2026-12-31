<script setup lang="ts">
const { t, locale } = useI18n();
useHead({ title: () => t("products.title") });
const auth = useAuthStore();

const products = computed(() => auth.account?.products ?? []);
const productCards = computed(() =>
  products.value.map((item) => ({
    item,
    display: resolveProductDisplay(item, locale.value),
  })),
);
const failedIcons = reactive<Record<string, boolean>>({});

watchEffect(() => {
  if (!auth.account) return;
  if (products.value.length === 1) {
    const only = products.value[0];
    if (only) {
      void navigateTo(`/p/${encodeURIComponent(only.productCode)}`, {
        replace: true,
      });
    }
  }
});
</script>

<template>
  <div v-if="products.length === 1" class="flex justify-center py-12">
    <UIcon
      name="i-lucide-loader-circle"
      class="size-6 animate-spin text-muted"
    />
  </div>

  <div v-else class="space-y-6">
    <AppPageHeader
      :title="t('products.title')"
      :description="t('products.description')"
    >
      <template #actions>
        <UButton
          to="/account/billing"
          color="neutral"
          variant="outline"
          icon="i-lucide-credit-card"
          :label="t('products.viewBilling')"
        />
      </template>
    </AppPageHeader>

    <AppEmptyState
      v-if="products.length === 0"
      icon="i-lucide-grid-2x2"
      :title="t('products.emptyTitle')"
      :description="t('products.emptyDescription')"
    >
      <UButton
        to="/account/settings"
        color="neutral"
        variant="outline"
        icon="i-lucide-settings"
        :label="t('nav.settings')"
      />
    </AppEmptyState>

    <div v-else class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      <UCard
        v-for="{ item, display } in productCards"
        :key="item.productId"
        :ui="{ body: 'flex h-full flex-col gap-4' }"
      >
        <div class="flex items-start justify-between gap-3">
          <div class="flex min-w-0 items-center gap-3">
            <img
              v-if="display.iconUrl && !failedIcons[item.productId]"
              :src="display.iconUrl"
              :alt="display.title"
              class="size-10 shrink-0 rounded-lg border border-default object-cover"
              @error="failedIcons[item.productId] = true"
            />
            <span
              v-else
              class="flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary/15 text-base font-bold text-primary"
            >
              {{ productInitial(display.title) }}
            </span>
            <div class="min-w-0">
              <h2 class="truncate text-base font-semibold text-highlighted">
                {{ display.title }}
              </h2>
              <UBadge
                v-if="item.activePlanName"
                color="primary"
                variant="subtle"
                size="xs"
                class="mt-1"
              >
                {{ item.activePlanName }}
              </UBadge>
              <span v-else class="text-xs text-muted">
                {{ t("products.noPlan") }}
              </span>
            </div>
          </div>
        </div>

        <p
          v-if="display.shortDescription"
          class="line-clamp-2 text-sm text-muted"
        >
          {{ display.shortDescription }}
        </p>

        <div class="rounded-lg bg-elevated/50 p-3">
          <AppCreditsBar
            :balance-milli="item.balanceMilli"
            :held-milli="item.heldMilli"
            :debt-milli="item.debtMilli"
            :plan-quota-milli="item.planQuotaMilli"
            :plan-remaining-milli="item.planRemainingMilli"
            :extra-remaining-milli="item.extraRemainingMilli"
            :extra-granted-milli="item.extraGrantedMilli"
            compact
          />
        </div>

        <div class="mt-auto flex items-center gap-2 pt-1">
          <UButton
            v-if="display.docsUrl"
            :to="display.docsUrl"
            target="_blank"
            rel="noopener noreferrer"
            color="neutral"
            variant="outline"
            icon="i-lucide-book-open"
            :aria-label="t('products.docs')"
            :title="t('products.docs')"
          />
          <UButton
            :to="`/p/${encodeURIComponent(item.productCode)}`"
            block
            color="primary"
            trailing-icon="i-lucide-arrow-right"
            :label="t('products.openCabinet')"
          />
        </div>
      </UCard>
    </div>
  </div>
</template>
