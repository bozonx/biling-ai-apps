<script setup lang="ts">
import { productNavPath } from "~/utils/admin-navigation";

definePageMeta({ layout: "admin" });

const { t, te } = useI18n();
const admin = useAdminStore();
const {
  product,
  productFeatures,
  productRates,
  productPlans,
  productCreditPacks,
  productAiModels,
  productMargins,
  productKeys,
  productWebhooks,
  productLimitPolicies,
  productQuotaKeys,
  productEntitlementKeys,
} = useAdminProduct();

const canViewAnalytics = computed(() => admin.can("analytics:read"));
const canViewIntegrations = computed(() => admin.can("integrations:read"));
const canEditSettings = computed(() => admin.can("catalog:write"));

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

const readinessChecks = computed(() => {
  if (!product.value?.id) return [];
  const id = String(product.value.id);
  const hasPublishedRate = productRates.value.some((r) =>
    Boolean(r.publishedAt),
  );
  const hasActiveModel = productAiModels.value.some(
    (m) => m.isActive !== false,
  );
  const hasPlans = productPlans.value.length > 0;
  const hasActiveKey = productKeys.value.some((k) => k.status !== "revoked");
  return [
    {
      key: "rate",
      label: t("admin.productDetail.readiness.rate"),
      ok: hasPublishedRate,
      to: canEditSettings.value ? productNavPath(id, "settings") : undefined,
    },
    {
      key: "models",
      label: t("admin.productDetail.readiness.models"),
      ok: hasActiveModel,
      to: productNavPath(id, "models"),
    },
    {
      key: "plans",
      label: t("admin.productDetail.readiness.plans"),
      ok: hasPlans,
      to: productNavPath(id, "plans"),
    },
    ...(canViewIntegrations.value
      ? [
          {
            key: "apiKey",
            label: t("admin.productDetail.readiness.apiKey"),
            ok: hasActiveKey,
            to: productNavPath(id, "integrations"),
          },
        ]
      : []),
  ];
});

const allChecksReady = computed(
  () =>
    readinessChecks.value.length > 0 &&
    readinessChecks.value.every((c) => c.ok),
);

const quickLinks = computed(() => {
  if (!product.value?.id) return [];
  const id = String(product.value.id);
  return [
    ...(canViewAnalytics.value
      ? [
          {
            title: t("admin.nav.product.analytics"),
            to: productNavPath(id, "analytics"),
            icon: "i-lucide-trending-up",
            count: totalRequests.value,
          },
        ]
      : []),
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
      title: t("admin.nav.product.creditPacks"),
      to: productNavPath(id, "credit-packs"),
      icon: "i-lucide-package",
      count: productCreditPacks.value.length,
    },
    {
      title: t("admin.nav.product.models"),
      to: productNavPath(id, "models"),
      icon: "i-lucide-cpu",
      count: productAiModels.value.length,
    },
    {
      title: t("admin.nav.product.entitlements"),
      to: productNavPath(id, "entitlements"),
      icon: "i-lucide-key-round",
      count: productEntitlementKeys.value.length,
    },
    {
      title: t("admin.nav.product.limits"),
      to: productNavPath(id, "limits"),
      icon: "i-lucide-gauge",
      count: productLimitPolicies.value.length + productQuotaKeys.value.length,
    },
    ...(canViewIntegrations.value
      ? [
          {
            title: t("admin.nav.product.integrations"),
            to: productNavPath(id, "integrations"),
            icon: "i-lucide-key-round",
            count: productKeys.value.length + productWebhooks.value.length,
          },
        ]
      : []),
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
            v-if="canEditSettings"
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

      <UCard>
        <template #header>
          <div class="flex items-center justify-between gap-2">
            <h2 class="text-sm font-semibold">
              {{ t("admin.productDetail.readiness.title") }}
            </h2>
            <UBadge
              :color="allChecksReady ? 'success' : 'warning'"
              variant="subtle"
              size="xs"
            >
              {{
                allChecksReady
                  ? t("admin.productDetail.readiness.ready")
                  : t("admin.productDetail.readiness.incomplete")
              }}
            </UBadge>
          </div>
        </template>
        <div class="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <NuxtLink
            v-for="check in readinessChecks"
            :key="check.key"
            :to="check.to || undefined"
            class="flex items-center gap-2 rounded-lg border border-default px-3 py-2 text-xs transition-colors"
            :class="check.to ? 'hover:bg-muted/40' : ''"
          >
            <UIcon
              :name="
                check.ok ? 'i-lucide-check-circle-2' : 'i-lucide-alert-circle'
              "
              class="size-4 shrink-0"
              :class="check.ok ? 'text-success' : 'text-warning'"
            />
            <span :class="check.ok ? 'text-muted' : 'font-medium text-default'">
              {{ check.label }}
            </span>
          </NuxtLink>
        </div>
      </UCard>

      <div
        v-if="canViewAnalytics"
        class="grid gap-4 sm:grid-cols-2 lg:grid-cols-4"
      >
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
