<script setup lang="ts">
import type {
  CatalogCreditPack,
  CatalogOffer,
  CatalogPlan,
} from "@billing/contracts";

const { t, locale } = useI18n();
const wallet = useWalletStore();
const {
  productCode: routeProductCode,
  productName,
  syncWalletProduct,
} = useProductContext();

useHead({
  title: () => t("storefront.pageTitle", { product: productName.value }),
});

const INTERVAL_ORDER: Record<string, number> = {
  day: 0,
  week: 1,
  month: 2,
  year: 3,
};

const selectedInterval = ref<string>("month");

watch(
  routeProductCode,
  (code) => {
    if (!code) return;
    selectedInterval.value = "month";
    syncWalletProduct();
    void wallet.fetchCatalog();
  },
  { immediate: true },
);

const catalog = computed(() => wallet.catalog);
const productCode = computed(
  () => catalog.value?.productCode ?? routeProductCode.value ?? "",
);
const productNames = computed(() => catalog.value?.productNames ?? {});
const plans = computed(() => catalog.value?.plans ?? []);
const productPlans = computed(() =>
  plans.value.filter((p) => p.kind !== "bundle"),
);
const bundlePlans = computed(() =>
  plans.value.filter((p) => p.kind === "bundle"),
);
const creditPacks = computed(() => catalog.value?.creditPacks ?? []);
const activePlanCodes = computed(
  () => new Set(catalog.value?.activePlanCodes ?? []),
);
const defaultPlanCode = computed(() => catalog.value?.defaultPlanCode ?? null);

function isDefaultPlan(plan: CatalogPlan): boolean {
  return defaultPlanCode.value !== null && plan.code === defaultPlanCode.value;
}

const isProductNotFound = computed(
  () => toApiError(wallet.catalogError).code === "PRODUCT_NOT_FOUND",
);

const availableIntervals = computed(() => {
  const seen = new Set<string>();
  for (const plan of plans.value) {
    for (const offer of plan.activeVersion.offers) {
      seen.add(offer.interval);
    }
  }
  return Array.from(seen).sort(
    (a, b) => (INTERVAL_ORDER[a] ?? 99) - (INTERVAL_ORDER[b] ?? 99),
  );
});

watch(
  availableIntervals,
  (intervals) => {
    if (intervals.length === 0) return;
    if (!intervals.includes(selectedInterval.value)) {
      selectedInterval.value = intervals.includes("month")
        ? "month"
        : (intervals[0] ?? "month");
    }
  },
  { immediate: true },
);

const maxYearlySavings = computed(() => getMaxYearlySavings(plans.value));

const yearlyBadgeLabel = computed(() => {
  const savings = maxYearlySavings.value;
  if (!savings) return null;
  return savings.varies
    ? t("storefront.saveUpToPercent", { percent: savings.maxPercent })
    : t("storefront.savePercent", { percent: savings.maxPercent });
});

const hasOffers = computed(
  () =>
    plans.value.some((p) => p.activeVersion.offers.length > 0) ||
    creditPacks.value.some((p) => p.offers.length > 0),
);

const isEmpty = computed(
  () =>
    !wallet.catalogLoading &&
    !wallet.catalogError &&
    catalog.value !== null &&
    plans.value.length === 0 &&
    creditPacks.value.length === 0,
);

function pickPlanOffer(plan: CatalogPlan): CatalogOffer | null {
  const offers = plan.activeVersion.offers;
  if (offers.length === 0) return null;
  return offers.find((o) => o.interval === selectedInterval.value) ?? null;
}

function getPlanYearlySavings(plan: CatalogPlan) {
  const offer = pickPlanOffer(plan);
  if (!offer) return null;
  return computeYearlySavings(plan, offer);
}

function getPlanTitle(plan: CatalogPlan): string {
  return readLocalizedDisplay(plan.display, "title", locale.value) ?? plan.name;
}

function getPlanDescription(plan: CatalogPlan): string | null {
  return readLocalizedDisplay(plan.display, "description", locale.value);
}

function getPlanBadge(plan: CatalogPlan): string | null {
  return readLocalizedDisplay(plan.display, "badge", locale.value);
}

function getPlanFeatures(plan: CatalogPlan): string[] {
  const custom = readLocalizedList(plan.display, "features", locale.value);
  if (custom.length > 0) return custom;
  return getPlanEntitlementsEntries(plan, productCode.value).map(
    ([key, value]) => formatEntitlementEntry(key, value, t),
  );
}

function getPackTitle(pack: CatalogCreditPack): string {
  return (
    readLocalizedDisplay(pack.display, "title", locale.value) ??
    t("storefront.packFallbackTitle", {
      amount: formatCredits(pack.creditsMilli, locale.value),
    })
  );
}

function getPackDescription(pack: CatalogCreditPack): string | null {
  return readLocalizedDisplay(pack.display, "description", locale.value);
}

function getPackBadge(pack: CatalogCreditPack): string | null {
  return readLocalizedDisplay(pack.display, "badge", locale.value);
}

function formatGrantInterval(interval: string, count: number): string {
  const intervalLabel = billingIntervalLabel(interval);
  if (count === 1) {
    return t("storefront.creditsPerSingleInterval", {
      interval: intervalLabel,
    });
  }
  return t("storefront.creditsPerInterval", {
    count,
    interval: intervalLabel,
  });
}

function formatOfferPriceLabel(amountMicros: string, currency: string): string {
  if (BigInt(amountMicros) === 0n) return t("storefront.free");
  return formatOfferPrice(amountMicros, currency, locale.value);
}

function formatOfferIntervalSuffix(offer: CatalogOffer): string {
  const label = billingIntervalLabel(offer.interval);
  return offer.intervalCount === 1
    ? `/ ${label}`
    : `/ ${offer.intervalCount} ${label}`;
}
</script>

<template>
  <AppEmptyState
    v-if="isProductNotFound"
    icon="i-lucide-package-x"
    :title="t('products.notFoundTitle')"
    :description="t('products.notFoundDescription')"
  >
    <UButton
      to="/"
      color="primary"
      icon="i-lucide-arrow-left"
      :label="t('products.backToProducts')"
    />
  </AppEmptyState>

  <div v-else class="space-y-6">
    <AppPageHeader
      :title="t('storefront.titleForProduct', { product: productName })"
      :description="t('storefront.description')"
    >
      <template #actions>
        <UButton
          icon="i-lucide-refresh-cw"
          color="neutral"
          variant="outline"
          :label="t('common.refresh')"
          :loading="wallet.catalogLoading"
          @click="wallet.fetchCatalog()"
        />
      </template>
    </AppPageHeader>

    <UAlert
      v-if="hasOffers"
      color="info"
      variant="subtle"
      icon="i-lucide-info"
      :title="t('storefront.checkoutNoticeTitle')"
      :description="t('storefront.checkoutNoticeDescription')"
    />

    <AppErrorState
      v-if="wallet.catalogError"
      :error="wallet.catalogError"
      :retrying="wallet.catalogLoading"
      @retry="wallet.fetchCatalog()"
    />

    <div
      v-else-if="wallet.catalogLoading && !catalog"
      class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3"
    >
      <USkeleton v-for="idx in 3" :key="idx" class="h-64 rounded-lg" />
    </div>

    <AppEmptyState
      v-else-if="isEmpty"
      icon="i-lucide-shopping-bag"
      :title="t('storefront.emptyTitle')"
      :description="t('storefront.emptyDescription')"
    />

    <template v-else-if="catalog">
      <AppSection
        v-if="productPlans.length > 0"
        :title="t('storefront.plansTitle')"
      >
        <template v-if="availableIntervals.length > 1" #actions>
          <div
            role="tablist"
            class="inline-flex items-center gap-0.5 rounded-lg border border-default bg-elevated/50 p-0.5"
          >
            <button
              v-for="interval in availableIntervals"
              :key="interval"
              type="button"
              role="tab"
              :aria-selected="selectedInterval === interval"
              class="inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors"
              :class="
                selectedInterval === interval
                  ? 'bg-default text-highlighted shadow-xs'
                  : 'text-muted hover:text-highlighted'
              "
              @click="selectedInterval = interval"
            >
              <span>{{ billingIntervalTabLabel(interval) }}</span>
              <UBadge
                v-if="interval === 'year' && yearlyBadgeLabel"
                color="success"
                variant="subtle"
                size="xs"
              >
                {{ yearlyBadgeLabel }}
              </UBadge>
            </button>
          </div>
        </template>

        <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <UCard
            v-for="plan in productPlans"
            :key="plan.id"
            :class="
              activePlanCodes.has(plan.code) ? 'ring-2 ring-success/60' : ''
            "
            :ui="{ body: 'flex h-full flex-col gap-4' }"
          >
            <div class="space-y-2">
              <div class="flex flex-wrap items-center gap-1.5">
                <UBadge color="neutral" variant="subtle" size="xs">
                  {{ planKindLabel(plan.kind) }}
                </UBadge>
                <UBadge
                  v-if="getPlanBadge(plan)"
                  color="primary"
                  variant="subtle"
                  size="xs"
                >
                  {{ getPlanBadge(plan) }}
                </UBadge>
                <UBadge
                  v-if="activePlanCodes.has(plan.code)"
                  color="success"
                  variant="subtle"
                  size="xs"
                >
                  {{ t("storefront.currentPlan") }}
                </UBadge>
              </div>

              <h3 class="text-lg font-semibold text-highlighted">
                {{ getPlanTitle(plan) }}
              </h3>

              <p v-if="getPlanDescription(plan)" class="text-sm text-muted">
                {{ getPlanDescription(plan) }}
              </p>
            </div>

            <div class="space-y-1">
              <template v-if="pickPlanOffer(plan)">
                <template v-if="getPlanYearlySavings(plan)">
                  <div class="flex flex-wrap items-baseline gap-2">
                    <span class="text-2xl font-semibold text-highlighted">
                      {{
                        formatOfferPriceLabel(
                          getPlanYearlySavings(plan)!.monthlyEquivalentMicros,
                          pickPlanOffer(plan)!.currency,
                        )
                      }}
                    </span>
                    <span class="text-sm text-muted">
                      / {{ billingIntervalLabel("month") }}
                    </span>
                    <span class="text-sm text-muted line-through">
                      {{
                        formatOfferPriceLabel(
                          getPlanYearlySavings(plan)!.monthlyAmountMicros,
                          pickPlanOffer(plan)!.currency,
                        )
                      }}
                    </span>
                    <UBadge color="success" variant="subtle" size="xs">
                      {{
                        t("storefront.savePercent", {
                          percent: getPlanYearlySavings(plan)!.savingsPercent,
                        })
                      }}
                    </UBadge>
                  </div>
                  <div class="text-xs text-muted">
                    {{
                      t("storefront.billedYearly", {
                        amount: formatOfferPriceLabel(
                          pickPlanOffer(plan)!.amountMicros,
                          pickPlanOffer(plan)!.currency,
                        ),
                      })
                    }}
                  </div>
                </template>
                <div v-else class="flex flex-wrap items-baseline gap-1.5">
                  <span class="text-2xl font-semibold text-highlighted">
                    {{
                      formatOfferPriceLabel(
                        pickPlanOffer(plan)!.amountMicros,
                        pickPlanOffer(plan)!.currency,
                      )
                    }}
                  </span>
                  <span class="text-sm text-muted">
                    {{ formatOfferIntervalSuffix(pickPlanOffer(plan)!) }}
                  </span>
                </div>
                <UBadge
                  v-if="pickPlanOffer(plan)!.trialDays > 0"
                  color="info"
                  variant="subtle"
                  size="xs"
                >
                  {{
                    t("storefront.trialDays", {
                      days: pickPlanOffer(plan)!.trialDays,
                    })
                  }}
                </UBadge>
              </template>
              <div
                v-else-if="isDefaultPlan(plan)"
                class="flex flex-wrap items-baseline gap-1.5"
              >
                <span class="text-2xl font-semibold text-highlighted">
                  {{ t("storefront.free") }}
                </span>
              </div>
              <div v-else class="text-sm text-muted">
                {{ t("storefront.priceNotSet") }}
              </div>
            </div>

            <div class="space-y-1.5 text-sm">
              <div
                v-if="getPlanCreditsMilli(plan, productCode)"
                class="flex items-center gap-1.5 text-highlighted"
              >
                <UIcon
                  name="i-lucide-coins"
                  class="size-4 shrink-0 text-primary"
                />
                <AppCredits
                  :milli="getPlanCreditsMilli(plan, productCode)"
                  class="font-medium"
                />
                <span class="text-muted">
                  {{
                    formatGrantInterval(
                      plan.activeVersion.creditGrantInterval,
                      plan.activeVersion.creditGrantIntervalCount,
                    )
                  }}
                </span>
              </div>

              <div
                v-if="getPlanTrialCreditsMilli(plan, productCode)"
                class="text-xs text-muted"
              >
                {{
                  t("storefront.trialCredits", {
                    amount: formatCredits(
                      getPlanTrialCreditsMilli(plan, productCode)!,
                      locale,
                    ),
                  })
                }}
              </div>
            </div>

            <ul
              v-if="getPlanFeatures(plan).length > 0"
              class="space-y-1.5 text-sm text-muted"
            >
              <li
                v-for="(feature, idx) in getPlanFeatures(plan)"
                :key="idx"
                class="flex items-start gap-2"
              >
                <UIcon
                  name="i-lucide-check"
                  class="mt-0.5 size-4 shrink-0 text-success"
                />
                <span>{{ feature }}</span>
              </li>
            </ul>

            <div class="mt-auto pt-2">
              <UButton
                block
                disabled
                :color="
                  activePlanCodes.has(plan.code)
                    ? 'success'
                    : isDefaultPlan(plan)
                      ? 'neutral'
                      : 'primary'
                "
                :variant="
                  activePlanCodes.has(plan.code) || isDefaultPlan(plan)
                    ? 'subtle'
                    : 'solid'
                "
                :label="
                  activePlanCodes.has(plan.code)
                    ? t('storefront.active')
                    : isDefaultPlan(plan)
                      ? t('storefront.includedByDefault')
                      : t('storefront.checkoutComingSoon')
                "
              />
            </div>
          </UCard>
        </div>
      </AppSection>

      <AppSection
        v-if="bundlePlans.length > 0"
        :title="t('storefront.bundlesTitle')"
        :description="t('storefront.bundlesDescription')"
      >
        <template
          v-if="productPlans.length === 0 && availableIntervals.length > 1"
          #actions
        >
          <div
            role="tablist"
            class="inline-flex items-center gap-0.5 rounded-lg border border-default bg-elevated/50 p-0.5"
          >
            <button
              v-for="interval in availableIntervals"
              :key="interval"
              type="button"
              role="tab"
              :aria-selected="selectedInterval === interval"
              class="inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors"
              :class="
                selectedInterval === interval
                  ? 'bg-default text-highlighted shadow-xs'
                  : 'text-muted hover:text-highlighted'
              "
              @click="selectedInterval = interval"
            >
              <span>{{ billingIntervalTabLabel(interval) }}</span>
              <UBadge
                v-if="interval === 'year' && yearlyBadgeLabel"
                color="success"
                variant="subtle"
                size="xs"
              >
                {{ yearlyBadgeLabel }}
              </UBadge>
            </button>
          </div>
        </template>

        <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <UCard
            v-for="plan in bundlePlans"
            :key="plan.id"
            :class="
              activePlanCodes.has(plan.code) ? 'ring-2 ring-success/60' : ''
            "
            :ui="{ body: 'flex h-full flex-col gap-4' }"
          >
            <div class="space-y-2">
              <div class="flex flex-wrap items-center gap-1.5">
                <UBadge color="info" variant="subtle" size="xs">
                  {{ planKindLabel(plan.kind) }}
                </UBadge>
                <UBadge
                  v-if="getPlanBadge(plan)"
                  color="primary"
                  variant="subtle"
                  size="xs"
                >
                  {{ getPlanBadge(plan) }}
                </UBadge>
                <UBadge
                  v-if="activePlanCodes.has(plan.code)"
                  color="success"
                  variant="subtle"
                  size="xs"
                >
                  {{ t("storefront.currentPlan") }}
                </UBadge>
              </div>

              <h3 class="text-lg font-semibold text-highlighted">
                {{ getPlanTitle(plan) }}
              </h3>

              <div class="flex flex-wrap items-center gap-1.5">
                <span class="text-xs text-muted">
                  {{ t("storefront.includedProducts") }}
                </span>
                <UBadge
                  v-for="code in plan.productScope"
                  :key="code"
                  :color="code === productCode ? 'primary' : 'neutral'"
                  variant="subtle"
                  size="xs"
                >
                  {{ productDisplayName(code, productNames) }}
                </UBadge>
              </div>

              <p v-if="getPlanDescription(plan)" class="text-sm text-muted">
                {{ getPlanDescription(plan) }}
              </p>
            </div>

            <div class="space-y-1">
              <template v-if="pickPlanOffer(plan)">
                <template v-if="getPlanYearlySavings(plan)">
                  <div class="flex flex-wrap items-baseline gap-2">
                    <span class="text-2xl font-semibold text-highlighted">
                      {{
                        formatOfferPriceLabel(
                          getPlanYearlySavings(plan)!.monthlyEquivalentMicros,
                          pickPlanOffer(plan)!.currency,
                        )
                      }}
                    </span>
                    <span class="text-sm text-muted">
                      / {{ billingIntervalLabel("month") }}
                    </span>
                    <span class="text-sm text-muted line-through">
                      {{
                        formatOfferPriceLabel(
                          getPlanYearlySavings(plan)!.monthlyAmountMicros,
                          pickPlanOffer(plan)!.currency,
                        )
                      }}
                    </span>
                    <UBadge color="success" variant="subtle" size="xs">
                      {{
                        t("storefront.savePercent", {
                          percent: getPlanYearlySavings(plan)!.savingsPercent,
                        })
                      }}
                    </UBadge>
                  </div>
                  <div class="text-xs text-muted">
                    {{
                      t("storefront.billedYearly", {
                        amount: formatOfferPriceLabel(
                          pickPlanOffer(plan)!.amountMicros,
                          pickPlanOffer(plan)!.currency,
                        ),
                      })
                    }}
                  </div>
                </template>
                <div v-else class="flex flex-wrap items-baseline gap-1.5">
                  <span class="text-2xl font-semibold text-highlighted">
                    {{
                      formatOfferPriceLabel(
                        pickPlanOffer(plan)!.amountMicros,
                        pickPlanOffer(plan)!.currency,
                      )
                    }}
                  </span>
                  <span class="text-sm text-muted">
                    {{ formatOfferIntervalSuffix(pickPlanOffer(plan)!) }}
                  </span>
                </div>
                <UBadge
                  v-if="pickPlanOffer(plan)!.trialDays > 0"
                  color="info"
                  variant="subtle"
                  size="xs"
                >
                  {{
                    t("storefront.trialDays", {
                      days: pickPlanOffer(plan)!.trialDays,
                    })
                  }}
                </UBadge>
              </template>
              <div
                v-else-if="isDefaultPlan(plan)"
                class="flex flex-wrap items-baseline gap-1.5"
              >
                <span class="text-2xl font-semibold text-highlighted">
                  {{ t("storefront.free") }}
                </span>
              </div>
              <div v-else class="text-sm text-muted">
                {{ t("storefront.priceNotSet") }}
              </div>
            </div>

            <div class="space-y-1.5 text-sm">
              <div
                v-if="getPlanCreditsMilli(plan, productCode)"
                class="flex items-center gap-1.5 text-highlighted"
              >
                <UIcon
                  name="i-lucide-coins"
                  class="size-4 shrink-0 text-primary"
                />
                <AppCredits
                  :milli="getPlanCreditsMilli(plan, productCode)"
                  class="font-medium"
                />
                <span class="text-muted">
                  {{
                    formatGrantInterval(
                      plan.activeVersion.creditGrantInterval,
                      plan.activeVersion.creditGrantIntervalCount,
                    )
                  }}
                </span>
              </div>

              <div
                v-if="getPlanTrialCreditsMilli(plan, productCode)"
                class="text-xs text-muted"
              >
                {{
                  t("storefront.trialCredits", {
                    amount: formatCredits(
                      getPlanTrialCreditsMilli(plan, productCode)!,
                      locale,
                    ),
                  })
                }}
              </div>
            </div>

            <ul
              v-if="getPlanFeatures(plan).length > 0"
              class="space-y-1.5 text-sm text-muted"
            >
              <li
                v-for="(feature, idx) in getPlanFeatures(plan)"
                :key="idx"
                class="flex items-start gap-2"
              >
                <UIcon
                  name="i-lucide-check"
                  class="mt-0.5 size-4 shrink-0 text-success"
                />
                <span>{{ feature }}</span>
              </li>
            </ul>

            <div class="mt-auto pt-2">
              <UButton
                block
                disabled
                :color="
                  activePlanCodes.has(plan.code)
                    ? 'success'
                    : isDefaultPlan(plan)
                      ? 'neutral'
                      : 'primary'
                "
                :variant="
                  activePlanCodes.has(plan.code) || isDefaultPlan(plan)
                    ? 'subtle'
                    : 'solid'
                "
                :label="
                  activePlanCodes.has(plan.code)
                    ? t('storefront.active')
                    : isDefaultPlan(plan)
                      ? t('storefront.includedByDefault')
                      : t('storefront.checkoutComingSoon')
                "
              />
            </div>
          </UCard>
        </div>
      </AppSection>

      <AppSection
        v-if="creditPacks.length > 0"
        id="packs"
        :title="t('storefront.creditPacksTitle')"
        class="scroll-mt-20"
      >
        <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <UCard
            v-for="pack in creditPacks"
            :key="pack.id"
            :ui="{ body: 'flex h-full flex-col gap-4' }"
          >
            <div class="space-y-2">
              <div
                v-if="getPackBadge(pack)"
                class="flex flex-wrap items-center gap-1.5"
              >
                <UBadge color="primary" variant="subtle" size="xs">
                  {{ getPackBadge(pack) }}
                </UBadge>
              </div>

              <h3 class="text-lg font-semibold text-highlighted">
                {{ getPackTitle(pack) }}
              </h3>

              <p v-if="getPackDescription(pack)" class="text-sm text-muted">
                {{ getPackDescription(pack) }}
              </p>
            </div>

            <div class="space-y-1">
              <div class="flex items-baseline gap-1.5">
                <AppCredits
                  :milli="pack.creditsMilli"
                  class="text-xl font-semibold text-highlighted"
                />
                <span class="text-sm text-muted">
                  {{ t("storefront.creditsUnit") }}
                </span>
              </div>
              <div class="text-xs text-muted">
                {{ t("storefront.validityDays", { days: pack.validityDays }) }}
              </div>
            </div>

            <div class="space-y-1.5">
              <template v-if="pack.offers.length > 0">
                <div
                  v-for="offer in pack.offers"
                  :key="offer.id"
                  class="flex items-center justify-between gap-2"
                >
                  <span class="text-lg font-semibold text-highlighted">
                    {{
                      formatOfferPriceLabel(offer.amountMicros, offer.currency)
                    }}
                  </span>
                  <UBadge
                    v-if="pack.offers.length > 1"
                    color="neutral"
                    variant="subtle"
                    size="xs"
                  >
                    {{ paymentSourceLabel(offer.source) }}
                  </UBadge>
                </div>
              </template>
              <div v-else class="text-sm text-muted">
                {{ t("storefront.priceNotSet") }}
              </div>
            </div>

            <div class="mt-auto pt-2">
              <UButton
                block
                disabled
                color="primary"
                variant="solid"
                :label="t('storefront.checkoutComingSoon')"
              />
            </div>
          </UCard>
        </div>
      </AppSection>
    </template>
  </div>
</template>
