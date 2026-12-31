<script setup lang="ts">
import {
  AI_PROVIDERS,
  accountProviderCredentialSummariesSchema,
  accountProviderCredentialSummarySchema,
  meEntitlementsSchema,
  providerCredentialTestResultSchema,
  type AccountProviderCredentialSummary,
} from "@billing/contracts";
import { z } from "zod";
import { errorMessageKey } from "~/utils/api-error";

const deleteByokResponseSchema = z.object({
  deleted: z.boolean(),
  provider: z.string(),
});

const { t, locale } = useI18n();
const auth = useAuthStore();
const wallet = useWalletStore();
const api = useApi();

const selectedProductId = ref<string>("");
const productOptions = computed(() =>
  (auth.account?.products ?? []).map((p) => ({
    label: resolveProductDisplay(p, locale.value).title,
    value: p.productId,
  })),
);
const activeProductId = computed(
  () =>
    selectedProductId.value ||
    wallet.activeProductId ||
    auth.account?.productId ||
    "",
);

watch(
  () => auth.account?.products,
  (list) => {
    if (!list?.length) return;
    if (
      !selectedProductId.value ||
      !list.some((p) => p.productId === selectedProductId.value)
    ) {
      const preferred = wallet.activeProductId || auth.account?.productId;
      selectedProductId.value =
        list.find((p) => p.productId === preferred)?.productId ??
        list[0]!.productId;
    }
  },
  { immediate: true },
);

const loading = ref(false);
const allowed = ref(false);
const rows = ref<AccountProviderCredentialSummary[]>([]);
const loadError = ref<string | null>(null);

const isModalOpen = ref(false);
const saving = ref(false);
const formError = ref<string | null>(null);
const testingProvider = ref<string | null>(null);
const deletingRow = ref<AccountProviderCredentialSummary | null>(null);
const deleting = ref(false);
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
  if (!activeProductId.value) return;
  loading.value = true;
  loadError.value = null;
  try {
    const productId = activeProductId.value;
    const [entitlements, credentials] = await Promise.all([
      api.get("/me/entitlements", meEntitlementsSchema, { productId }),
      api.get(
        "/me/provider-credentials",
        accountProviderCredentialSummariesSchema,
        { productId },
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
  activeProductId,
  () => {
    void load();
  },
  { immediate: true },
);

function openAdd(provider?: string) {
  if (!allowed.value) return;
  form.provider = provider ?? AI_PROVIDERS[0] ?? "openai";
  form.apiKey = "";
  form.validate = true;
  formError.value = null;
  isModalOpen.value = true;
}

async function submit() {
  if (!activeProductId.value || !allowed.value) return;
  saving.value = true;
  formError.value = null;
  try {
    await api.request(
      "/me/provider-credentials",
      accountProviderCredentialSummarySchema,
      {
        method: "POST",
        query: { productId: activeProductId.value },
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
  if (!activeProductId.value) return;
  testingProvider.value = provider;
  feedback.value = null;
  try {
    const res = await api.request(
      `/me/provider-credentials/${encodeURIComponent(provider)}/test`,
      providerCredentialTestResultSchema,
      {
        method: "POST",
        query: { productId: activeProductId.value },
      },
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

async function confirmDelete() {
  if (!activeProductId.value || !deletingRow.value) return;
  const provider = deletingRow.value.provider;
  deleting.value = true;
  try {
    await api.request(
      `/me/provider-credentials/${encodeURIComponent(provider)}/delete`,
      deleteByokResponseSchema,
      {
        method: "POST",
        query: { productId: activeProductId.value },
      },
    );
    deletingRow.value = null;
    await load();
  } catch (err) {
    feedback.value = {
      provider,
      ok: false,
      message: t(errorMessageKey(err)),
    };
  } finally {
    deleting.value = false;
  }
}
</script>

<template>
  <AppSection
    :title="t('settings.byok.title')"
    :description="t('settings.byok.description')"
  >
    <template #actions>
      <div class="flex items-center gap-2">
        <USelect
          v-if="productOptions.length > 1"
          v-model="selectedProductId"
          :items="productOptions"
          value-key="value"
          size="xs"
          class="w-40"
          :aria-label="t('settings.byok.selectProduct')"
        />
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
      </div>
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
    <div v-else class="space-y-3">
      <UAlert
        v-if="!allowed"
        color="neutral"
        variant="subtle"
        icon="i-lucide-lock"
        :description="t('settings.byok.notAllowed')"
      />
      <div v-if="rows.length === 0 && allowed" class="text-sm text-muted py-2">
        {{ t("settings.byok.empty") }}
      </div>
      <div v-else-if="rows.length > 0" class="divide-y divide-default">
        <div
          v-for="row in rows"
          :key="row.id"
          class="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
          <div class="space-y-1">
            <div class="flex items-center gap-2 flex-wrap">
              <span class="font-medium text-sm">{{ row.provider }}</span>
              <code
                class="text-xs px-1.5 py-0.5 rounded bg-muted/50 text-muted"
              >
                {{ row.keyHint }}
              </code>
              <UBadge
                :color="row.status === 'active' ? 'success' : 'neutral'"
                variant="subtle"
                size="xs"
              >
                {{
                  row.status === "active"
                    ? t("settings.byok.statusActive")
                    : t("settings.byok.statusDisabled")
                }}
              </UBadge>
            </div>
            <div
              v-if="row.lastUsedAt"
              class="text-xs text-muted flex items-center gap-1"
            >
              <span>{{ t("settings.byok.lastUsed") }}:</span>
              <AppDateTime :value="row.lastUsedAt" />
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
              v-if="allowed"
              color="neutral"
              variant="ghost"
              size="xs"
              icon="i-lucide-pencil"
              @click="openAdd(row.provider)"
            >
              {{ t("settings.byok.replace") }}
            </UButton>
          </div>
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
        <div
          class="flex w-full items-center gap-2"
          :class="
            rows.some((r) => r.provider === form.provider)
              ? 'justify-between'
              : 'justify-end'
          "
        >
          <UButton
            v-if="rows.some((r) => r.provider === form.provider)"
            color="error"
            variant="ghost"
            icon="i-lucide-trash-2"
            @click="
              deletingRow =
                rows.find((r) => r.provider === form.provider) ?? null;
              isModalOpen = false;
            "
          >
            {{ t("common.delete") }}
          </UButton>
          <div class="flex items-center gap-2">
            <UButton
              color="neutral"
              variant="ghost"
              @click="isModalOpen = false"
            >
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
        </div>
      </template>
    </UModal>

    <UModal
      :open="Boolean(deletingRow)"
      :title="t('settings.byok.deleteTitle')"
      @update:open="
        (open) => {
          if (!open) deletingRow = null;
        }
      "
    >
      <template #body>
        <p class="text-sm text-muted">
          {{
            t("settings.byok.deleteConfirm", {
              provider: deletingRow?.provider ?? "",
            })
          }}
        </p>
      </template>
      <template #footer>
        <div class="flex justify-end gap-2">
          <UButton color="neutral" variant="ghost" @click="deletingRow = null">
            {{ t("common.cancel") }}
          </UButton>
          <UButton color="error" :loading="deleting" @click="confirmDelete">
            {{ t("common.delete") }}
          </UButton>
        </div>
      </template>
    </UModal>
  </AppSection>
</template>
