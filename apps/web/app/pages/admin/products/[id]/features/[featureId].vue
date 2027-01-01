<script setup lang="ts">
import type { DropdownMenuItem } from "@nuxt/ui";
definePageMeta({ layout: "admin" });

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const admin = useAdminStore();

const productId = computed(() => String(route.params.id || ""));
const featureId = computed(() => String(route.params.featureId || ""));

const product = computed(() => {
  const list = admin.catalog.products as Array<Record<string, any>> | undefined;
  return (
    list?.find((p) => p.id === productId.value || p.code === productId.value) ??
    null
  );
});

const productFeatures = computed(() => {
  const pid = product.value?.id ?? productId.value;
  if (!pid) return [];
  const list = admin.catalog.features as Array<Record<string, any>> | undefined;
  return list?.filter((f) => f.productId === pid) ?? [];
});

const feature = computed(() => {
  const list = admin.catalog.features as Array<Record<string, any>> | undefined;
  return (
    list?.find(
      (f) =>
        f.id === featureId.value &&
        (!product.value?.id || f.productId === product.value.id),
    ) ?? null
  );
});

useHead({
  title: () =>
    feature.value
      ? `${feature.value.key} — ${product.value?.name ?? t("admin.sections.features")}`
      : t("admin.featureDetail.notFound"),
});

function formatEnum(value: unknown): string {
  const str = String(value ?? "");
  if (!str) return "";
  return t(localeKeyFor(adminValues, str));
}

function hasJsonContent(value: unknown): boolean {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value as Record<string, unknown>).length > 0
  );
}

const backToFeatures = computed(() =>
  product.value?.id
    ? `/admin/products/${product.value.id}/features`
    : `/admin/products/${productId.value}/features`,
);

const featureSwitchItems = computed(() =>
  productFeatures.value.map((f) => ({
    label: String(f.key),
    value: String(f.id),
  })),
);

function onSelectFeature(newId: string) {
  if (newId && newId !== feature.value?.id) {
    const pid = product.value?.id ?? productId.value;
    void router.push(`/admin/products/${pid}/features/${newId}`);
  }
}

const defaultModel = computed(() => {
  if (!feature.value?.defaultModelId) return null;
  const list = admin.catalog.aiModels as Array<Record<string, any>> | undefined;
  return list?.find((m) => m.id === feature.value?.defaultModelId) ?? null;
});

const featurePrices = computed(() => {
  if (!feature.value?.id) return [];
  const list = admin.catalog.prices as Array<Record<string, any>> | undefined;
  return (list ?? [])
    .filter((p) => p.featureId === feature.value?.id)
    .sort((a, b) => Number(b.version) - Number(a.version));
});

const nextPriceVersion = computed(() => {
  if (!featurePrices.value.length) return 1;
  const max = Math.max(
    ...featurePrices.value.map((p) => Number(p.version) || 0),
  );
  return max + 1;
});

const featureModalScope = computed(() =>
  product.value
    ? { productId: product.value.id, productCode: product.value.code }
    : undefined,
);

// Edit feature modal
const isEditModalOpen = ref(false);

// Status toggle confirmation modal
const isStatusConfirmOpen = ref(false);
const isUpdatingStatus = ref(false);
const nextStatus = computed<"active" | "disabled">(() =>
  feature.value?.status === "active" ? "disabled" : "active",
);

async function confirmToggleStatus() {
  if (!feature.value?.id) return;
  isUpdatingStatus.value = true;
  try {
    const ok = await admin.updateEntity(
      "feature",
      feature.value.id,
      ["status"],
      { status: nextStatus.value },
    );
    if (ok) {
      isStatusConfirmOpen.value = false;
    }
  } finally {
    isUpdatingStatus.value = false;
  }
}

// Delete confirmation modal
const isDeleteConfirmOpen = ref(false);
const isDeleting = ref(false);

const featureActions = computed<DropdownMenuItem[]>(() => [
  {
    label:
      nextStatus.value === "disabled"
        ? t("admin.featureDetail.deactivate")
        : t("admin.featureDetail.activate"),
    icon:
      nextStatus.value === "disabled"
        ? "i-lucide-pause-circle"
        : "i-lucide-play-circle",
    onSelect: () => {
      isStatusConfirmOpen.value = true;
    },
  },
  { type: "separator" },
  {
    label: t("common.delete"),
    icon: "i-lucide-trash-2",
    color: "error",
    onSelect: () => {
      isDeleteConfirmOpen.value = true;
    },
  },
]);

async function confirmDelete() {
  if (!feature.value?.id) return;
  isDeleting.value = true;
  try {
    const ok = await admin.deleteEntity("feature", feature.value.id);
    if (ok) {
      isDeleteConfirmOpen.value = false;
      await router.push(backToFeatures.value);
    }
  } finally {
    isDeleting.value = false;
  }
}
</script>

<template>
  <div class="space-y-6">
    <!-- Breadcrumbs -->
    <AppBreadcrumb
      :back-to="backToFeatures"
      :back-label="t('admin.featureDetail.backToProduct')"
      :current-label="feature?.key ?? featureId"
      :current-value="feature?.id ?? featureId"
      :switch-items="featureSwitchItems"
      :switch-aria-label="t('admin.featureDetail.switchFeature')"
      @select="onSelectFeature"
    />

    <!-- Feature not found state -->
    <div v-if="!feature" class="py-12">
      <AppEmptyState
        :title="t('admin.featureDetail.notFound')"
        :description="t('admin.featureDetail.notFoundDesc')"
        icon="i-lucide-tag"
      >
        <template #actions>
          <UButton
            :to="backToFeatures"
            color="primary"
            icon="i-lucide-arrow-left"
          >
            {{ t("admin.featureDetail.backToProduct") }}
          </UButton>
        </template>
      </AppEmptyState>
    </div>

    <!-- Feature Loaded Content -->
    <div v-else class="space-y-6">
      <!-- Feature Header Card -->
      <UCard>
        <div
          class="flex flex-col sm:flex-row sm:items-start justify-between gap-4"
        >
          <div class="flex items-start gap-3 min-w-0">
            <div class="p-2.5 rounded-lg bg-primary/10 text-primary shrink-0">
              <UIcon name="i-lucide-tag" class="size-6" />
            </div>
            <div class="min-w-0 space-y-2">
              <div class="flex flex-wrap items-center gap-2">
                <h1 class="text-xl font-bold font-mono tracking-tight">
                  {{ feature.key }}
                </h1>
                <UBadge
                  :color="feature.status === 'active' ? 'success' : 'neutral'"
                  variant="subtle"
                  size="sm"
                >
                  {{ formatEnum(feature.status) }}
                </UBadge>
                <UBadge
                  v-if="feature.pricing !== 'metered'"
                  color="info"
                  variant="outline"
                  size="sm"
                >
                  {{ formatEnum(feature.pricing) }}
                </UBadge>
              </div>
              <div class="flex flex-col gap-1 text-xs text-muted">
                <div class="flex items-center gap-1.5 font-mono">
                  <span>ID:</span>
                  <AppCopyValue :value="feature.id" />
                </div>
                <div
                  v-if="feature.createdAt"
                  class="flex items-center gap-1 whitespace-nowrap"
                >
                  <span>{{ t("admin.fields.createdAt") }}:</span>
                  <AppDateTime :value="String(feature.createdAt)" />
                </div>
              </div>
            </div>
          </div>

          <div class="flex items-center gap-2 shrink-0">
            <UButton
              color="neutral"
              variant="soft"
              size="sm"
              icon="i-lucide-pencil"
              @click="isEditModalOpen = true"
            >
              {{ t("common.edit") }}
            </UButton>
            <UDropdownMenu :items="featureActions" :content="{ align: 'end' }">
              <UButton
                color="neutral"
                variant="ghost"
                size="sm"
                icon="i-lucide-ellipsis-vertical"
                :aria-label="t('admin.moreActions')"
              />
            </UDropdownMenu>
          </div>
        </div>
      </UCard>

      <!-- Feature Settings Section -->
      <AppSection :title="t('admin.featureDetail.settings')">
        <AppSettingRow :title="t('admin.fields.pricing')">
          <UBadge color="info" variant="subtle" size="sm">
            {{ formatEnum(feature.pricing) }}
          </UBadge>
        </AppSettingRow>
        <USeparator />
        <AppSettingRow :title="t('admin.fields.defaultHoldTtlSec')">
          <UBadge color="neutral" variant="subtle" size="sm">
            {{ feature.defaultHoldTtlSec }}
            {{ t("admin.productDetail.duration.sec") }}
          </UBadge>
        </AppSettingRow>
        <template v-if="feature.pricing === 'metered'">
          <USeparator />
          <AppSettingRow :title="t('admin.fields.defaultModelId')">
            <NuxtLink
              v-if="defaultModel"
              :to="`/admin/models/${defaultModel.id}`"
              class="inline-flex items-center gap-1 text-primary hover:underline text-sm font-medium"
            >
              <UIcon name="i-lucide-cpu" class="size-3.5 text-muted shrink-0" />
              <span
                >{{ defaultModel.provider }} / {{ defaultModel.model }}</span
              >
            </NuxtLink>
            <span v-else class="text-sm text-muted">
              {{ t("admin.featureDetail.noDefaultModel") }}
            </span>
          </AppSettingRow>
        </template>
        <USeparator />
        <AppSettingRow
          :title="t('admin.fields.requires')"
          :align="hasJsonContent(feature.requires) ? 'start' : 'center'"
        >
          <AdminRequirementsBadges
            v-if="hasJsonContent(feature.requires)"
            :requires="feature.requires"
            :product-id="productId"
          />
          <span v-else class="text-sm text-muted">
            {{ t("admin.featureDetail.noRequires") }}
          </span>
        </AppSettingRow>
      </AppSection>

      <!-- Feature Prices -->
      <div class="space-y-4">
        <UAlert
          v-if="feature.pricing === 'metered'"
          color="info"
          variant="subtle"
          icon="i-lucide-info"
          :title="t('admin.featureDetail.meteredPricesHintTitle')"
          :description="t('admin.featureDetail.meteredPricesHint')"
        />

        <AdminDataTable
          v-if="feature.pricing === 'fixed' || featurePrices.length > 0"
          section="prices"
          :rows="featurePrices"
          :hide-columns="['id', 'featureId']"
          :default-values="{
            featureId: feature.id,
            version: nextPriceVersion,
          }"
          :locked-fields="['featureId', 'version']"
          :scope="featureModalScope"
        />
      </div>

      <!-- Edit Feature Modal -->
      <AdminEntityModal
        v-model:open="isEditModalOpen"
        action="feature"
        mode="edit"
        :initial-data="feature"
        :locked-fields="['productId', 'key']"
        :scope="featureModalScope"
      />

      <!-- Status Toggle Confirmation Modal -->
      <UModal
        v-model:open="isStatusConfirmOpen"
        :title="
          feature.status === 'active'
            ? t('admin.featureDetail.deactivateTitle')
            : t('admin.featureDetail.activateTitle')
        "
      >
        <template #body>
          <p class="text-sm text-muted">
            {{
              feature.status === "active"
                ? t("admin.featureDetail.deactivateConfirm", {
                    key: feature.key,
                  })
                : t("admin.featureDetail.activateConfirm", {
                    key: feature.key,
                  })
            }}
          </p>
        </template>
        <template #footer>
          <div class="flex justify-end gap-2">
            <UButton
              color="neutral"
              variant="ghost"
              @click="isStatusConfirmOpen = false"
            >
              {{ t("common.cancel") }}
            </UButton>
            <UButton
              :color="feature.status === 'active' ? 'warning' : 'success'"
              :loading="isUpdatingStatus"
              @click="confirmToggleStatus"
            >
              {{
                feature.status === "active"
                  ? t("admin.featureDetail.deactivate")
                  : t("admin.featureDetail.activate")
              }}
            </UButton>
          </div>
        </template>
      </UModal>
      <!-- Delete Confirmation Modal -->
      <AppConfirmModal
        v-model:open="isDeleteConfirmOpen"
        :title="t('admin.featureDetail.deleteTitle')"
        :description="
          t('admin.featureDetail.deleteConfirm', { key: feature.key })
        "
        :confirm-text="t('common.delete')"
        color="error"
        :loading="isDeleting"
        @confirm="confirmDelete"
      />
    </div>
  </div>
</template>
