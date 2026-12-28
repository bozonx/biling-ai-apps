<script setup lang="ts">
import { productNavPath } from "~/utils/admin-navigation";

definePageMeta({ layout: "admin" });

const { t, te } = useI18n();
const {
  product,
  productFeatures,
  productPlans,
  productAiModels,
  productMargins,
  productKeys,
  productWebhooks,
  productLimitPolicies,
  productQuotaKeys,
  productEntitlementKeys,
} = useAdminProduct();

useHead({
  title: () =>
    product.value
      ? `${product.value.name} (${product.value.code})`
      : t("admin.productDetail.notFound"),
});

function formatEnum(value: unknown): string {
  const str = String(value ?? "");
  if (!str) return "";
  const key = `admin.enums.${str}`;
  return te(key) ? t(key) : str;
}

const iconUrl = computed(() => {
  const raw = product.value?.display;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const url = (raw as Record<string, unknown>).iconUrl;
  return typeof url === "string" && url.trim() ? url.trim() : undefined;
});

const iconLoadError = ref(false);
watch(iconUrl, () => {
  iconLoadError.value = false;
});
const hasValidIcon = computed(
  () => Boolean(iconUrl.value) && !iconLoadError.value,
);

const totalRevenueNanos = computed(() =>
  productMargins.value.reduce(
    (acc, row) => acc + Number(row.valueNanos ?? 0),
    0,
  ),
);
const totalCostNanos = computed(() =>
  productMargins.value.reduce(
    (acc, row) => acc + Number(row.costNanos ?? 0),
    0,
  ),
);
const totalMarginNanos = computed(() =>
  productMargins.value.reduce(
    (acc, row) => acc + Number(row.marginNanos ?? 0),
    0,
  ),
);
const totalRequests = computed(() =>
  productMargins.value.reduce((acc, row) => acc + Number(row.requests ?? 0), 0),
);

function formatUsdNanos(nanos: number): string {
  const usd = nanos / 1_000_000_000;
  return `$${usd.toFixed(Math.abs(usd) > 0 && Math.abs(usd) < 0.01 ? 4 : 2)}`;
}

const quickLinks = computed(() => {
  if (!product.value?.id) return [];
  const id = String(product.value.id);
  return [
    {
      title: t("admin.nav.product.analytics"),
      to: productNavPath(id, "analytics"),
      icon: "i-lucide-trending-up",
      count: totalRequests.value,
    },
    {
      title: t("admin.nav.product.features"),
      to: productNavPath(id, "features"),
      icon: "i-lucide-tags",
      count: productFeatures.value.length,
    },
    {
      title: t("admin.nav.product.plans"),
      to: productNavPath(id, "plans"),
      icon: "i-lucide-layers",
      count: productPlans.value.length,
    },
    {
      title: t("admin.nav.product.models"),
      to: productNavPath(id, "models"),
      icon: "i-lucide-cpu",
      count: productAiModels.value.length,
    },
    {
      title: t("admin.nav.product.limits"),
      to: productNavPath(id, "limits"),
      icon: "i-lucide-gauge",
      count:
        productLimitPolicies.value.length +
        productQuotaKeys.value.length +
        productEntitlementKeys.value.length,
    },
    {
      title: t("admin.nav.product.integrations"),
      to: productNavPath(id, "integrations"),
      icon: "i-lucide-key-round",
      count: productKeys.value.length + productWebhooks.value.length,
    },
  ];
});
</script>

<template>
  <div class="space-y-6">
    <div v-if="!product" class="py-12">
      <AppEmptyState
        :title="t('admin.productDetail.notFound')"
        :description="t('admin.productDetail.notFoundDesc')"
        icon="i-lucide-package-x"
      >
        <template #actions>
          <UButton
            to="/admin/products"
            color="primary"
            icon="i-lucide-arrow-left"
          >
            {{ t("admin.productDetail.backToProducts") }}
          </UButton>
        </template>
      </AppEmptyState>
    </div>

    <div v-else class="space-y-6">
      <UCard>
        <div
          class="flex flex-col sm:flex-row sm:items-start justify-between gap-4"
        >
          <div class="flex items-start gap-3 min-w-0">
            <div
              v-if="hasValidIcon"
              class="size-11 rounded-lg border border-default bg-muted/20 overflow-hidden shrink-0 flex items-center justify-center"
            >
              <img
                :src="iconUrl"
                :alt="product.name"
                class="size-full object-cover"
                @error="iconLoadError = true"
              />
            </div>
            <div
              v-else
              class="size-11 rounded-lg border border-dashed border-default bg-muted/30 text-muted shrink-0 flex items-center justify-center"
            >
              <UIcon name="i-lucide-package" class="size-5" />
            </div>
            <div class="min-w-0 space-y-2">
              <div class="flex flex-wrap items-center gap-2">
                <h1 class="text-xl font-bold tracking-tight">
                  {{ product.name }}
                </h1>
                <UBadge
                  :color="product.status === 'active' ? 'success' : 'neutral'"
                  variant="subtle"
                  size="sm"
                >
                  {{ formatEnum(product.status) }}
                </UBadge>
                <UBadge color="neutral" variant="outline" size="sm">
                  {{ product.code }}
                </UBadge>
              </div>
              <div class="flex flex-col gap-1 text-xs text-muted">
                <div class="flex items-center gap-1.5 font-mono">
                  <span>ID:</span>
                  <AppCopyValue :value="product.id" />
                </div>
                <div
                  v-if="product.createdAt"
                  class="flex items-center gap-1 whitespace-nowrap"
                >
                  <span>{{ t("admin.fields.createdAt") }}:</span>
                  <AppDateTime :value="String(product.createdAt)" />
                </div>
              </div>
            </div>
          </div>

          <UButton
            :to="productNavPath(String(product.id), 'settings')"
            color="neutral"
            variant="soft"
            size="sm"
            icon="i-lucide-settings"
          >
            {{ t("admin.nav.product.settings") }}
          </UButton>
        </div>
      </UCard>

      <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <AppStatCard
          :label="t('admin.analytics.revenue')"
          :value="formatUsdNanos(totalRevenueNanos)"
          icon="i-lucide-dollar-sign"
        />
        <AppStatCard
          :label="t('admin.analytics.cost')"
          :value="formatUsdNanos(totalCostNanos)"
          icon="i-lucide-cpu"
        />
        <AppStatCard
          :label="t('admin.analytics.margin')"
          :value="formatUsdNanos(totalMarginNanos)"
          icon="i-lucide-trending-up"
        />
        <AppStatCard
          :label="t('admin.analytics.requests')"
          :value="totalRequests.toLocaleString()"
          icon="i-lucide-activity"
        />
      </div>

      <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <NuxtLink
          v-for="link in quickLinks"
          :key="link.to"
          :to="link.to"
          class="flex items-center justify-between gap-3 p-4 rounded-xl border border-default bg-default hover:bg-muted/30 transition-colors"
        >
          <div class="flex items-center gap-3 min-w-0">
            <div class="p-2 rounded-lg bg-muted/60 text-muted shrink-0">
              <UIcon :name="link.icon" class="size-4" />
            </div>
            <span class="text-sm font-medium truncate">{{ link.title }}</span>
          </div>
          <UBadge color="neutral" variant="subtle" size="sm">
            {{ link.count }}
          </UBadge>
        </NuxtLink>
      </div>
    </div>
  </div>
</template>
