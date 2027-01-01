<script setup lang="ts">
import {
  ADMIN_NAVIGATION,
  extractProductIdFromPath,
  filterNavGroups,
  getProductNavigation,
  switchProductPath,
} from "~/utils/admin-navigation";
import { localeKey } from "~/utils/locale-keys";

const { t } = useI18n();
const route = useRoute();
const admin = useAdminStore();

const mobileMenuOpen = ref(false);

watch(
  () => route.fullPath,
  () => {
    mobileMenuOpen.value = false;
  },
);

onMounted(() => {
  void admin.resolve();
});

const products = computed(
  () =>
    (admin.catalog.products as Array<Record<string, any>> | undefined) ?? [],
);

const activeProductId = computed(() => extractProductIdFromPath(route.path));

const activeProduct = computed(() =>
  products.value.find(
    (product) =>
      product.id === activeProductId.value ||
      product.code === activeProductId.value,
  ),
);

const headerNavigation = useTemplateRef<HTMLElement>("headerNavigation");

watch(
  [headerNavigation, activeProductId, activeProduct],
  ([navigation]) => {
    navigation
      ?.querySelector('[aria-current="true"]')
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  },
  { flush: "post" },
);

const productNavigation = computed(() =>
  activeProductId.value
    ? filterNavGroups(getProductNavigation(activeProductId.value), admin.can)
    : [],
);

const productMainGroups = computed(() =>
  productNavigation.value.filter((group) => !group.footer),
);

const productFooterItems = computed(() =>
  productNavigation.value
    .filter((group) => group.footer)
    .flatMap((group) => group.items),
);

const visibleGlobalGroups = computed(() =>
  filterNavGroups(ADMIN_NAVIGATION, admin.can),
);

const analyticsGroup = computed(() =>
  visibleGlobalGroups.value.find((g) => !g.labelKey),
);
const restGlobalGroups = computed(() =>
  visibleGlobalGroups.value.filter((g) => Boolean(g.labelKey)),
);

const globalSettingsNavItems = computed(() =>
  admin.can("catalog:write")
    ? [
        {
          labelKey: localeKey("admin.nav.settings"),
          to: "/admin/settings",
          icon: "i-lucide-settings",
        },
      ]
    : [],
);

function sectionCount(sectionKey?: string): number | null {
  if (!sectionKey) return null;
  const list = admin.catalog[sectionKey];
  return Array.isArray(list) ? list.length : null;
}

const userLabel = computed(
  () =>
    admin.staffMe?.displayName ||
    (admin.authMode === "dev"
      ? "dev-admin"
      : (admin.staffMe?.roles[0] ?? "Staff")),
);

const callbackError = computed(() => {
  const code = route.query.auth_error;
  return typeof code === "string" && code.length > 0
    ? new ApiError(code)
    : null;
});

const userMenuItems = computed(() => {
  const groups = [];
  if (admin.can("catalog:write")) {
    groups.push([
      {
        label: t("admin.nav.settings"),
        icon: "i-lucide-settings",
        to: "/admin/settings",
      },
    ]);
  }
  groups.push([
    {
      label: t("admin.disconnect"),
      icon: "i-lucide-log-out",
      color: "error" as const,
      onSelect: () => {
        admin.disconnect();
        void navigateTo("/admin");
      },
    },
  ]);
  return groups;
});
</script>

<template>
  <div class="min-h-screen bg-default">
    <!-- Unauthenticated Login Screen -->
    <div
      v-if="!admin.isAuthenticated"
      class="flex min-h-screen items-center justify-center p-4 bg-muted/20"
    >
      <div class="w-full max-w-md space-y-6">
        <div class="text-center space-y-2">
          <div
            class="inline-flex p-3 rounded-xl bg-primary/10 text-primary mb-2"
          >
            <UIcon name="i-lucide-shield-check" class="size-8" />
          </div>
          <div class="flex items-center justify-center gap-2">
            <h1 class="text-2xl font-bold tracking-tight">
              {{ t("admin.title") }}
            </h1>
            <CommonInfoTooltip :text="t('admin.tokenHint')" wide />
          </div>
        </div>

        <UCard>
          <div class="space-y-4">
            <template v-if="admin.oidcEnabled">
              <UButton
                block
                size="lg"
                icon="i-lucide-key-round"
                :loading="admin.busy"
                @click="admin.signInSso(route.fullPath)"
              >
                {{ t("admin.signInSso") }}
              </UButton>
            </template>
            <template v-else>
              <UButton block size="lg" icon="i-lucide-key-round" disabled>
                {{ t("admin.signInSso") }}
              </UButton>
              <p class="-mt-2 text-center text-xs text-dimmed">
                {{ t("admin.ssoUnavailable") }}
              </p>
            </template>

            <template v-if="admin.devEnabled">
              <USeparator :label="t('auth.or')" />
              <UButton
                variant="outline"
                color="neutral"
                block
                icon="i-lucide-terminal"
                :loading="admin.busy"
                @click="admin.signInDev"
              >
                {{ t("admin.signInDev") }}
              </UButton>
            </template>
          </div>
        </UCard>

        <UAlert
          v-if="callbackError"
          color="error"
          :title="t(errorMessageKey(callbackError))"
          icon="i-lucide-alert-circle"
        />
        <UAlert
          v-else-if="admin.error"
          color="error"
          :title="t('admin.failed')"
          icon="i-lucide-alert-circle"
        />
      </div>
    </div>

    <!-- Authenticated Admin Interface with Left Sidebar -->
    <div v-else class="min-h-screen bg-default">
      <!-- Fixed Header -->
      <header
        class="fixed inset-x-0 top-0 z-20 h-14 border-b border-default bg-default/95 backdrop-blur"
      >
        <div class="flex items-center gap-3 px-4 h-full">
          <UButton
            class="md:hidden"
            icon="i-lucide-menu"
            color="neutral"
            variant="ghost"
            size="sm"
            @click="mobileMenuOpen = !mobileMenuOpen"
          />

          <nav
            ref="headerNavigation"
            :aria-label="t('admin.title')"
            class="flex h-full min-w-0 flex-1 items-stretch gap-1 overflow-x-auto overscroll-x-contain"
          >
            <NuxtLink
              to="/admin"
              aria-current-value="true"
              :aria-current="!activeProductId ? 'true' : undefined"
              class="flex shrink-0 items-center gap-2 whitespace-nowrap border-b-2 border-transparent px-3 text-sm font-medium text-muted hover:bg-muted/50 hover:text-default aria-[current=true]:border-primary aria-[current=true]:text-primary"
            >
              <UIcon name="i-lucide-shield" class="size-4" />
              <span>{{ t("admin.title") }}</span>
            </NuxtLink>

            <template v-if="admin.can('catalog:read')">
              <NuxtLink
                v-for="product in products"
                :key="product.id"
                :to="switchProductPath(route.path, String(product.id))"
                aria-current-value="true"
                :aria-current="product === activeProduct ? 'true' : undefined"
                class="flex shrink-0 items-center gap-2 whitespace-nowrap border-b-2 border-transparent px-3 text-sm font-medium text-muted hover:bg-muted/50 hover:text-default aria-[current=true]:border-primary aria-[current=true]:text-primary"
              >
                <span
                  class="size-2 rounded-full"
                  :class="
                    product.status === 'active'
                      ? 'bg-emerald-500'
                      : 'bg-neutral-400'
                  "
                />
                {{ product.name }}
              </NuxtLink>
            </template>
          </nav>

          <div class="flex shrink-0 items-center">
            <UDropdownMenu :items="userMenuItems" :content="{ align: 'end' }">
              <UButton
                color="neutral"
                variant="ghost"
                class="flex items-center gap-2"
                :aria-label="userLabel"
              >
                <UAvatar icon="i-lucide-user" size="xs" />
                <span class="text-sm font-medium hidden sm:inline">
                  {{ userLabel }}
                </span>
                <UIcon
                  name="i-lucide-chevron-down"
                  class="size-3.5 text-muted hidden sm:inline"
                />
              </UButton>
            </UDropdownMenu>
          </div>
        </div>
      </header>

      <!-- Backdrop for mobile menu -->
      <div
        v-if="mobileMenuOpen"
        class="fixed inset-0 z-10 bg-black/50 md:hidden"
        @click="mobileMenuOpen = false"
      />

      <!-- Left Sidebar -->
      <aside
        class="fixed inset-y-0 left-0 z-10 w-60 pt-14 border-r border-default bg-default overflow-y-auto transition-transform duration-200 md:translate-x-0"
        :class="
          mobileMenuOpen
            ? 'translate-x-0'
            : '-translate-x-full md:translate-x-0'
        "
      >
        <!-- Product Workspace Navigation -->
        <nav v-if="activeProductId" class="flex flex-col min-h-full p-3">
          <div class="flex-1 space-y-5">
            <AdminSidebarNavGroup
              v-for="(group, groupIndex) in productMainGroups"
              :key="group.labelKey ?? `product-group-${groupIndex}`"
              :label="group.labelKey ? t(group.labelKey) : undefined"
              :items="group.items"
              :current-path="route.path"
            />
          </div>

          <div
            v-if="productFooterItems.length > 0"
            class="mt-auto pt-3 border-t border-default"
          >
            <AdminSidebarNavGroup
              :items="productFooterItems"
              :current-path="route.path"
            />
          </div>
        </nav>

        <!-- Global Platform Navigation -->
        <nav v-else class="flex flex-col min-h-full p-3">
          <div class="flex-1 space-y-5">
            <!-- Top overview group (no header) -->
            <AdminSidebarNavGroup
              v-if="analyticsGroup"
              :items="analyticsGroup.items"
              :current-path="route.path"
              :section-count="sectionCount"
            />

            <!-- Remaining global groups -->
            <AdminSidebarNavGroup
              v-for="(group, groupIndex) in restGlobalGroups"
              :key="group.labelKey ?? `global-group-${groupIndex}`"
              :label="group.labelKey ? t(group.labelKey) : undefined"
              :items="group.items"
              :current-path="route.path"
              :section-count="sectionCount"
            />
          </div>

          <div
            v-if="globalSettingsNavItems.length > 0"
            class="mt-auto pt-3 border-t border-default"
          >
            <AdminSidebarNavGroup
              :items="globalSettingsNavItems"
              :current-path="route.path"
            />
          </div>
        </nav>
      </aside>

      <!-- Main Content Area -->
      <main class="pt-14 md:pl-60 min-h-screen bg-muted/10">
        <div class="p-4 sm:p-6 max-w-7xl mx-auto space-y-6">
          <UAlert
            v-if="admin.error"
            color="error"
            :title="t('admin.failed')"
            icon="i-lucide-alert-circle"
            class="mb-4"
          />

          <UAlert
            v-if="admin.secret"
            color="warning"
            :title="t('admin.secret')"
            :description="admin.secret"
            icon="i-lucide-key"
            class="mb-4"
          />

          <slot />
        </div>
      </main>
    </div>
  </div>
</template>
