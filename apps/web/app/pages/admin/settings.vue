<script setup lang="ts">
import { staffRoles } from "~/utils/admin-locale-keys";
import { localeKeyFor } from "~/utils/locale-keys";

definePageMeta({ layout: "admin" });

const { t } = useI18n();
const admin = useAdminStore();
const toast = useToast();

useHead({ title: () => t("admin.settings.title") });

async function onReload() {
  const ok = await admin.load();
  toast.add({
    title: t(ok ? "admin.settings.reloaded" : "admin.settings.reloadFailed"),
    color: ok ? "success" : "error",
  });
}
</script>

<template>
  <div class="space-y-6">
    <AppPageHeader :title="t('admin.settings.title')" />

    <AppSection :title="t('settings.appearance.title')">
      <AppSettingRow
        :title="t('theme.title')"
        :description="t('theme.description')"
      >
        <AppThemeSwitcher variant="buttons" />
      </AppSettingRow>
      <USeparator />
      <AppSettingRow
        :title="t('language.title')"
        :description="t('language.description')"
      >
        <AppLanguageSwitcher />
      </AppSettingRow>
    </AppSection>

    <AppSection :title="t('admin.settings.session')">
      <AppSettingRow :title="t('admin.settings.signedInAs')">
        <div class="text-sm text-right">
          <div class="font-medium">
            {{
              admin.staffMe?.displayName ||
              admin.staffMe?.email ||
              t("admin.staff.unnamed")
            }}
          </div>
          <div
            v-if="admin.staffMe?.displayName && admin.staffMe.email"
            class="text-muted"
          >
            {{ admin.staffMe.email }}
          </div>
        </div>
      </AppSettingRow>
      <USeparator />
      <AppSettingRow :title="t('admin.staff.roles')">
        <div class="flex flex-wrap gap-1">
          <UBadge
            v-for="role in admin.staffMe?.roles"
            :key="role"
            variant="subtle"
          >
            {{ t(localeKeyFor(staffRoles, role)) }}
          </UBadge>
        </div>
      </AppSettingRow>
      <USeparator />
      <AppSettingRow :title="t('admin.settings.signOut')">
        <UButton
          color="error"
          variant="outline"
          icon="i-lucide-log-out"
          :label="t('auth.signOut')"
          @click="admin.disconnect"
        />
      </AppSettingRow>
    </AppSection>

    <UCard>
      <details>
        <summary class="cursor-pointer font-semibold text-sm">
          {{ t("admin.settings.diagnostics") }}
        </summary>
        <div class="mt-3">
          <AppSettingRow :title="t('admin.settings.authMethod')">
            <UBadge color="neutral" variant="subtle">
              {{
                t(
                  admin.authMode === "oidc"
                    ? "admin.settings.oidcSession"
                    : "admin.settings.devSession",
                )
              }}
            </UBadge>
          </AppSettingRow>
          <USeparator />
          <AppSettingRow :title="t('admin.settings.devMode')">
            <UBadge
              :color="admin.devEnabled ? 'success' : 'neutral'"
              variant="subtle"
            >
              {{
                t(
                  admin.devEnabled
                    ? "admin.settings.devEnabled"
                    : "admin.settings.devDisabled",
                )
              }}
            </UBadge>
          </AppSettingRow>
          <USeparator />
          <AppSettingRow :title="t('admin.settings.endpoint')">
            <span class="font-mono text-xs text-muted">/api/v1/admin</span>
          </AppSettingRow>
          <USeparator />
          <AppSettingRow
            :title="t('admin.settings.referenceCache')"
            :description="t('admin.settings.cacheDescription')"
          >
            <UButton
              color="neutral"
              variant="outline"
              icon="i-lucide-refresh-cw"
              :loading="admin.busy"
              :label="t('admin.settings.reloadCatalog')"
              @click="onReload"
            />
          </AppSettingRow>
        </div>
      </details>
    </UCard>
  </div>
</template>
