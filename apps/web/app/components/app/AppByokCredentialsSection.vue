<script setup lang="ts">
import { AI_PROVIDERS } from "@billing/contracts";
import { errorMessageKey } from "~/utils/api-error";

interface ByokRow {
  id: string;
  provider: string;
  keyHint: string;
  status: "active" | "disabled";
  lastUsedAt: string | null;
}

const { t } = useI18n();
const auth = useAuthStore();

const loading = ref(false);
const allowed = ref(false);
const rows = ref<ByokRow[]>([]);
const loadError = ref<string | null>(null);

const isModalOpen = ref(false);
const saving = ref(false);
const formError = ref<string | null>(null);
const testingProvider = ref<string | null>(null);
const deletingProvider = ref<string | null>(null);
const feedback = ref<{ provider: string; ok: boolean; message: string } | null>(
  null,
);

const form = reactive({
  provider: AI_PROVIDERS[0] ?? "openai",
  apiKey: "",
  validate: true,
});

const providerOptions = computed(() =>
  AI_PROVIDERS.map((p) => ({ label: p, value: p })),
);

async function load() {
  if (!auth.account?.productId) return;
  loading.value = true;
  loadError.value = null;
  try {
    const productId = auth.account.productId;
    const [entitlements, credentials] = await Promise.all([
      $fetch<{ entitlements: Record<string, unknown> }>(
        `/api/v1/me/entitlements?productId=${encodeURIComponent(productId)}`,
      ),
      $fetch<ByokRow[]>(
        `/api/v1/me/provider-credentials?productId=${encodeURIComponent(productId)}`,
      ),
    ]);
    allowed.value = entitlements.entitlements["byok.allowed"] === true;
    rows.value = credentials;
  } catch (err) {
    loadError.value = t(errorMessageKey(err));
  } finally {
    loading.value = false;
  }
}

watch(
  () => auth.account?.productId,
  () => {
    void load();
  },
  { immediate: true },
);

function openAdd(provider?: string) {
  form.provider = provider ?? AI_PROVIDERS[0] ?? "openai";
  form.apiKey = "";
  form.validate = true;
  formError.value = null;
  isModalOpen.value = true;
}

async function submit() {
  if (!auth.account?.productId) return;
  saving.value = true;
  formError.value = null;
  try {
    await $fetch(
      `/api/v1/me/provider-credentials?productId=${encodeURIComponent(auth.account.productId)}`,
      {
        method: "POST",
        body: {
          provider: form.provider,
          apiKey: form.apiKey.trim(),
          validate: form.validate,
        },
      },
    );
    isModalOpen.value = false;
    await load();
  } catch (err) {
    formError.value = t(errorMessageKey(err));
  } finally {
    saving.value = false;
  }
}

async function testKey(provider: string) {
  if (!auth.account?.productId) return;
  testingProvider.value = provider;
  feedback.value = null;
  try {
    const res = await $fetch<{
      valid: boolean;
      skipped?: boolean;
      errorCode?: string;
    }>(
      `/api/v1/me/provider-credentials/${encodeURIComponent(provider)}/test?productId=${encodeURIComponent(auth.account.productId)}`,
      { method: "POST" },
    );
    feedback.value = {
      provider,
      ok: res.valid,
      message: res.valid
        ? res.skipped
          ? t("settings.byok.testSkipped")
          : t("settings.byok.testOk")
        : t(errorMessageKey({ data: { code: res.errorCode } })),
    };
  } catch (err) {
    feedback.value = {
      provider,
      ok: false,
      message: t(errorMessageKey(err)),
    };
  } finally {
    testingProvider.value = null;
  }
}

async function removeKey(provider: string) {
  if (!auth.account?.productId) return;
  deletingProvider.value = provider;
  try {
    await $fetch(
      `/api/v1/me/provider-credentials/${encodeURIComponent(provider)}/delete?productId=${encodeURIComponent(auth.account.productId)}`,
      { method: "POST" },
    );
    await load();
  } catch (err) {
    feedback.value = {
      provider,
      ok: false,
      message: t(errorMessageKey(err)),
    };
  } finally {
    deletingProvider.value = null;
  }
}
</script>

<template>
  <AppSection
    :title="t('settings.byok.title')"
    :description="t('settings.byok.description')"
  >
    <template #actions>
      <UButton
        v-if="allowed"
        color="primary"
        variant="soft"
        size="xs"
        icon="i-lucide-plus"
        @click="openAdd()"
      >
        {{ t("settings.byok.add") }}
      </UButton>
    </template>

    <UAlert
      v-if="loadError"
      color="error"
      variant="subtle"
      :description="loadError"
    />
    <div v-else-if="loading" class="text-sm text-muted py-2">
      {{ t("common.loading") }}
    </div>
    <UAlert
      v-else-if="!allowed"
      color="neutral"
      variant="subtle"
      icon="i-lucide-lock"
      :description="t('settings.byok.notAllowed')"
    />
    <div v-else-if="rows.length === 0" class="text-sm text-muted py-2">
      {{ t("settings.byok.empty") }}
    </div>
    <div v-else class="divide-y divide-default">
      <div
        v-for="row in rows"
        :key="row.id"
        class="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
      >
        <div class="space-y-1">
          <div class="flex items-center gap-2">
            <span class="font-medium text-sm">{{ row.provider }}</span>
            <code class="text-xs px-1.5 py-0.5 rounded bg-muted/50 text-muted">
              {{ row.keyHint }}
            </code>
          </div>
          <p
            v-if="feedback && feedback.provider === row.provider"
            class="text-xs"
            :class="feedback.ok ? 'text-success' : 'text-error'"
          >
            {{ feedback.message }}
          </p>
        </div>
        <div class="flex items-center gap-1.5">
          <UButton
            color="neutral"
            variant="ghost"
            size="xs"
            icon="i-lucide-activity"
            :loading="testingProvider === row.provider"
            @click="testKey(row.provider)"
          >
            {{ t("settings.byok.test") }}
          </UButton>
          <UButton
            color="neutral"
            variant="ghost"
            size="xs"
            icon="i-lucide-pencil"
            @click="openAdd(row.provider)"
          >
            {{ t("settings.byok.replace") }}
          </UButton>
          <UButton
            color="error"
            variant="ghost"
            size="xs"
            icon="i-lucide-trash-2"
            :loading="deletingProvider === row.provider"
            @click="removeKey(row.provider)"
          />
        </div>
      </div>
    </div>

    <UModal v-model:open="isModalOpen" :title="t('settings.byok.modalTitle')">
      <template #body>
        <form id="byok-key-form" class="space-y-4" @submit.prevent="submit">
          <UAlert
            v-if="formError"
            color="error"
            variant="subtle"
            :description="formError"
          />
          <UFormField :label="t('settings.byok.provider')" required>
            <USelect
              v-model="form.provider"
              :items="providerOptions"
              class="w-full"
            />
          </UFormField>
          <UFormField :label="t('settings.byok.apiKey')" required>
            <UInput
              v-model="form.apiKey"
              type="password"
              autocomplete="off"
              class="w-full"
            />
          </UFormField>
          <UCheckbox
            v-model="form.validate"
            :label="t('settings.byok.validateBeforeSave')"
          />
        </form>
      </template>
      <template #footer>
        <div class="flex justify-end gap-2">
          <UButton color="neutral" variant="ghost" @click="isModalOpen = false">
            {{ t("common.cancel") }}
          </UButton>
          <UButton
            type="submit"
            form="byok-key-form"
            color="primary"
            :loading="saving"
            :disabled="!form.apiKey.trim()"
          >
            {{ t("common.save") }}
          </UButton>
        </div>
      </template>
    </UModal>
  </AppSection>
</template>
