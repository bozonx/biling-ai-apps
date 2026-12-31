<script setup lang="ts">
import {
  ADMIN_NAVIGATION,
  extractProductIdFromPath,
  filterNavGroups,
  findAdminNavItem,
  getProductNavigation,
  isAdminNavActive,
  productNavPath,
  switchProductPath,
} from "~/utils/admin-navigation";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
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

const activeProduct = computed(() => {
  if (!activeProductId.value) return null;
  return (
    products.value.find(
      (p) => p.id === activeProductId.value || p.code === activeProductId.value,
    ) ?? null
  );
});

const productSelectOptions = computed(() =>
  products.value.map((p) => ({
    label: `${p.name} (${p.code})`,
    value: String(p.id),
  })),
);

const selectedProductModel = computed({
  get: () => String(activeProduct.value?.id ?? activeProductId.value ?? ""),
  set: (newId: string) => {
    if (newId && newId !== activeProduct.value?.id) {
      void router.push(switchProductPath(route.path, newId));
    }
  },
});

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
  visibleGlobalGroups.value.find(
    (g) => g.labelKey === "admin.nav.groups.analytics",
  ),
);
const restGlobalGroups = computed(() =>
  visibleGlobalGroups.value.filter(
    (g) => g.labelKey !== "admin.nav.groups.analytics",
  ),
);

const sidebarProducts = computed(() => {
  const active = products.value.filter((p) => p.status === "active");
  const list = active.length > 0 ? active : products.value;
  return list.slice(0, 5);
});

const current = computed(() => findAdminNavItem(route.path));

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

          <NuxtLink
            to="/admin"
            class="font-semibold text-sm tracking-tight shrink-0 flex items-center gap-2"
          >
            <UIcon name="i-lucide-shield" class="size-4 text-primary" />
            <span>{{ t("admin.title") }}</span>
          </NuxtLink>

          <span
            v-if="activeProduct && current"
            class="text-xs text-muted hidden sm:inline border-l border-default pl-3 ml-1 truncate"
          >
            {{ activeProduct.name }} · {{ t(current.item.labelKey) }}
          </span>
          <span
            v-else-if="current"
            class="text-xs text-muted hidden sm:inline border-l border-default pl-3 ml-1 truncate"
          >
            {{ current.group.labelKey ? `${t(current.group.labelKey)} · ` : "" }}{{ t(current.item.labelKey) }}
          </span>

          <div class="ml-auto flex items-center gap-2 sm:gap-3">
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

            <UButton
              color="neutral"
              variant="ghost"
              size="sm"
              icon="i-lucide-log-out"
              :aria-label="t('admin.disconnect')"
              @click="admin.disconnect"
            >
              <span class="hidden sm:inline">{{ t("admin.disconnect") }}</span>
            </UButton>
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
          <div class="space-y-2 pb-3 border-b border-default">
            <NuxtLink
              to="/admin"
              class="flex items-center gap-2 px-2 py-1.5 text-xs font-medium text-muted hover:text-default rounded-md hover:bg-muted/50 transition-colors"
            >
              <UIcon name="i-lucide-arrow-left" class="size-3.5 shrink-0" />
              <span class="truncate">{{ t("admin.nav.backToGlobal") }}</span>
            </NuxtLink>

            <USelect
              v-if="productSelectOptions.length > 0"
              v-model="selectedProductModel"
              :items="productSelectOptions"
              size="sm"
              class="w-full"
              :aria-label="t('admin.productDetail.switchProduct')"
            />
          </div>

          <div class="flex-1 pt-4 space-y-5">
            <div
              v-for="(group, groupIndex) in productMainGroups"
              :key="group.labelKey ?? `product-group-${groupIndex}`"
            >
              <div
                v-if="group.labelKey"
                class="px-2.5 pb-1.5 text-[11px] font-medium uppercase tracking-wider text-dimmed"
              >
                {{ t(group.labelKey) }}
              </div>

              <div class="space-y-0.5">
                <NuxtLink
                  v-for="item in group.items"
                  :key="item.to"
                  :to="item.to"
                  class="flex items-center gap-2 px-2.5 py-1.5 text-sm rounded-md transition-colors"
                  :class="
                    isAdminNavActive(route.path, item.to, item.exact)
                      ? 'bg-muted text-default font-medium'
                      : 'text-muted hover:bg-muted/50 hover:text-default'
                  "
                >
                  <UIcon :name="item.icon" class="size-4 shrink-0" />
                  <span class="truncate">{{ t(item.labelKey) }}</span>
                </NuxtLink>
              </div>
            </div>
          </div>

          <div
            v-if="productFooterItems.length > 0"
            class="mt-auto pt-3 border-t border-default space-y-0.5"
          >
            <NuxtLink
              v-for="item in productFooterItems"
              :key="item.to"
              :to="item.to"
              class="flex items-center gap-2 px-2.5 py-1.5 text-sm rounded-md transition-colors"
              :class="
                isAdminNavActive(route.path, item.to, item.exact)
                  ? 'bg-muted text-default font-medium'
                  : 'text-muted hover:bg-muted/50 hover:text-default'
              "
            >
              <UIcon :name="item.icon" class="size-4 shrink-0" />
              <span class="truncate">{{ t(item.labelKey) }}</span>
            </NuxtLink>
          </div>
        </nav>

        <!-- Global Platform Navigation -->
        <nav v-else class="p-3 space-y-5">
          <!-- Analytics group -->
          <div v-if="analyticsGroup">
            <div
              v-if="analyticsGroup.labelKey"
              class="flex items-center gap-2 px-2 pb-1.5 text-xs font-semibold uppercase tracking-wider text-muted"
            >
              <UIcon
                v-if="analyticsGroup.icon"
                :name="analyticsGroup.icon"
                class="size-3.5"
              />
              <span>{{ t(analyticsGroup.labelKey) }}</span>
            </div>

            <div class="space-y-0.5">
              <NuxtLink
                v-for="item in analyticsGroup.items"
                :key="item.to"
                :to="item.to"
                class="flex items-center gap-2 px-2.5 py-1.5 text-sm rounded-md transition-colors"
                :class="
                  isAdminNavActive(route.path, item.to, item.exact)
                    ? 'bg-muted text-default font-medium'
                    : 'text-muted hover:bg-muted/50 hover:text-default'
                "
              >
                <UIcon :name="item.icon" class="size-4 shrink-0" />
                <span class="truncate">{{ t(item.labelKey) }}</span>

                <UBadge
                  v-if="sectionCount(item.sectionKey) !== null"
                  color="neutral"
                  variant="subtle"
                  size="xs"
                  class="ml-auto"
                >
                  {{ sectionCount(item.sectionKey) }}
                </UBadge>
              </NuxtLink>
            </div>
          </div>

          <!-- Products list directly in global menu -->
          <div v-if="admin.can('catalog:read')">
            <div
              class="flex items-center gap-2 px-2 pb-1.5 text-xs font-semibold uppercase tracking-wider text-muted"
            >
              <UIcon name="i-lucide-package" class="size-3.5" />
              <span>{{ t("admin.nav.groups.products") }}</span>
            </div>

            <div class="space-y-0.5">
              <NuxtLink
                v-for="prod in sidebarProducts"
                :key="prod.id"
                :to="productNavPath(String(prod.id), '')"
                class="flex items-center gap-2 px-2.5 py-1.5 text-sm rounded-md transition-colors text-muted hover:bg-muted/50 hover:text-default"
              >
                <span
                  class="size-2 rounded-full shrink-0"
                  :class="
                    prod.status === 'active'
                      ? 'bg-emerald-500'
                      : 'bg-neutral-400'
                  "
                />
                <span class="truncate">{{ prod.name }}</span>
              </NuxtLink>

              <NuxtLink
                to="/admin/products"
                class="flex items-center gap-2 px-2.5 py-1.5 text-sm rounded-md transition-colors"
                :class="
                  isAdminNavActive(route.path, '/admin/products')
                    ? 'bg-muted text-default font-medium'
                    : 'text-muted hover:bg-muted/50 hover:text-default'
                "
              >
                <UIcon name="i-lucide-boxes" class="size-4 shrink-0" />
                <span class="truncate">{{ t("admin.nav.allProducts") }}</span>
                <UBadge
                  v-if="sectionCount('products') !== null"
                  color="neutral"
                  variant="subtle"
                  size="xs"
                  class="ml-auto"
                >
                  {{ sectionCount("products") }}
                </UBadge>
              </NuxtLink>
            </div>
          </div>

          <!-- Remaining global groups -->
          <div v-for="group in restGlobalGroups" :key="group.labelKey">
            <div
              v-if="group.labelKey"
              class="flex items-center gap-2 px-2 pb-1.5 text-xs font-semibold uppercase tracking-wider text-muted"
            >
              <UIcon
                v-if="group.icon"
                :name="group.icon"
                class="size-3.5"
              />
              <span>{{ t(group.labelKey) }}</span>
            </div>

            <div class="space-y-0.5">
              <NuxtLink
                v-for="item in group.items"
                :key="item.to"
                :to="item.to"
                class="flex items-center gap-2 px-2.5 py-1.5 text-sm rounded-md transition-colors"
                :class="
                  isAdminNavActive(route.path, item.to, item.exact)
                    ? 'bg-muted text-default font-medium'
                    : 'text-muted hover:bg-muted/50 hover:text-default'
                "
              >
                <UIcon :name="item.icon" class="size-4 shrink-0" />
                <span class="truncate">{{ t(item.labelKey) }}</span>

                <UBadge
                  v-if="sectionCount(item.sectionKey) !== null"
                  color="neutral"
                  variant="subtle"
                  size="xs"
                  class="ml-auto"
                >
                  {{ sectionCount(item.sectionKey) }}
                </UBadge>
              </NuxtLink>
            </div>
          </div>

          <div
            v-if="admin.can('catalog:write')"
            class="pt-2 border-t border-default space-y-0.5"
          >
            <NuxtLink
              to="/admin/settings"
              class="flex items-center gap-2 px-2.5 py-1.5 text-sm rounded-md transition-colors"
              :class="
                isAdminNavActive(route.path, '/admin/settings')
                  ? 'bg-muted text-default font-medium'
                  : 'text-muted hover:bg-muted/50 hover:text-default'
              "
            >
              <UIcon name="i-lucide-settings" class="size-4 shrink-0" />
              <span class="truncate">{{ t("admin.nav.settings") }}</span>
            </NuxtLink>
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
