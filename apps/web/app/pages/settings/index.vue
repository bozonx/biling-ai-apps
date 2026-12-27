<script setup lang="ts">
const { t } = useI18n();
useHead({ title: () => t("settings.title") });
const auth = useAuthStore();

const profileForm = reactive({
  displayName: auth.account?.displayName ?? "",
  email: auth.account?.email ?? "",
  country: auth.account?.country ?? "",
  locale: auth.account?.locale ?? "en-US",
});
const saving = ref(false);
const saved = ref(false);
const saveError = ref<unknown>(null);

watch(
  () => auth.account,
  (acc) => {
    if (!acc) return;
    profileForm.displayName = acc.displayName ?? "";
    profileForm.email = acc.email ?? "";
    profileForm.country = acc.country ?? "";
    profileForm.locale = acc.locale ?? "en-US";
  },
  { immediate: true },
);

async function saveProfile() {
  saving.value = true;
  saved.value = false;
  saveError.value = null;
  try {
    await auth.updateProfile({
      displayName: profileForm.displayName.trim() || null,
      email: profileForm.email.trim() || null,
      country: profileForm.country.trim() || null,
      locale: profileForm.locale,
    });
    saved.value = true;
  } catch (err) {
    saveError.value = err;
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <div class="space-y-6">
    <AppPageHeader
      :title="t('settings.title')"
      :description="t('settings.description')"
    />

    <AppSection :title="t('settings.account.title')">
      <AppSettingRow :title="t('settings.account.signInMethod')">
        <UBadge
          :color="auth.method === 'dev' ? 'warning' : 'neutral'"
          variant="subtle"
        >
          {{ auth.method === "dev" ? t("auth.devAccount") : t("auth.account") }}
        </UBadge>
      </AppSettingRow>
      <USeparator />
      <AppSettingRow
        v-if="auth.account?.status"
        :title="t('settings.account.status')"
      >
        <UBadge
          :color="
            auth.account.status === 'active'
              ? 'success'
              : auth.account.status === 'suspended'
                ? 'warning'
                : 'error'
          "
          variant="subtle"
        >
          {{ auth.account.status }}
        </UBadge>
      </AppSettingRow>
      <USeparator v-if="auth.account?.status" />
      <AppSettingRow :title="t('settings.account.accountId')">
        <AppCopyValue v-if="auth.account" :value="auth.account.accountId" />
      </AppSettingRow>
      <USeparator />
      <AppSettingRow :title="t('settings.account.productId')">
        <AppCopyValue v-if="auth.account" :value="auth.account.productId" />
      </AppSettingRow>
    </AppSection>

    <AppSection :title="t('settings.profile.title')">
      <form class="space-y-4" @submit.prevent="saveProfile">
        <div class="grid gap-4 sm:grid-cols-2">
          <UFormField :label="t('settings.profile.displayName')">
            <UInput v-model="profileForm.displayName" class="w-full" />
          </UFormField>
          <UFormField :label="t('settings.profile.email')">
            <UInput v-model="profileForm.email" type="email" class="w-full" />
          </UFormField>
          <UFormField :label="t('settings.profile.country')">
            <UInput
              v-model="profileForm.country"
              maxlength="2"
              placeholder="US"
              class="w-full"
            />
          </UFormField>
          <UFormField :label="t('settings.profile.locale')">
            <USelect
              v-model="profileForm.locale"
              :items="['en-US', 'ru']"
              class="w-full"
            />
          </UFormField>
        </div>
        <UAlert
          v-if="saveError"
          color="error"
          variant="subtle"
          :description="t(errorMessageKey(saveError))"
        />
        <div class="flex items-center gap-3">
          <UButton type="submit" color="primary" :loading="saving">
            {{ t("common.save") }}
          </UButton>
          <span v-if="saved" class="text-xs text-success">
            {{ t("settings.profile.saved") }}
          </span>
        </div>
      </form>
    </AppSection>

    <AppByokCredentialsSection />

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

    <AppSection>
      <AppSettingRow
        :title="t('auth.signOut')"
        :description="t('settings.account.signOutDescription')"
      >
        <UButton
          color="error"
          variant="outline"
          icon="i-lucide-log-out"
          :label="t('auth.signOut')"
          @click="auth.signOut()"
        />
      </AppSettingRow>
    </AppSection>
  </div>
</template>
