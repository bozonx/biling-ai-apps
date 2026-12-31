<script setup lang="ts">
import { AI_PROVIDERS } from "@billing/contracts";
import { errorMessageKey } from "~/utils/api-error";

interface CredentialConfig {
  baseUrl?: string;
  organizationId?: string;
  region?: string;
}

interface ProductCredentialRow {
  id: string;
  productId: string;
  provider: string;
  keyHint: string;
  keyVersion: number;
  config: CredentialConfig | null;
  status: "active" | "disabled";
  lastUsedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

const props = defineProps<{
  productId: string;
  rows: ProductCredentialRow[];
}>();

const { t } = useI18n();
const admin = useAdminStore();

const isModalOpen = ref(false);
const editingRow = ref<ProductCredentialRow | null>(null);
const saving = ref(false);
const formError = ref<string | null>(null);
const actionFeedback = ref<{
  id: string;
  ok: boolean;
  message: string;
} | null>(null);
const testingId = ref<string | null>(null);
const deletingRow = ref<ProductCredentialRow | null>(null);
const deleting = ref(false);

const form = reactive({
  provider: AI_PROVIDERS[0] ?? "openai",
  apiKey: "",
  baseUrl: "",
  organizationId: "",
  region: "",
  status: "active" as "active" | "disabled",
  validate: true,
});

const providerOptions = computed(() =>
  AI_PROVIDERS.map((p) => ({ label: p, value: p })),
);

const statusOptions = computed(() => [
  { label: t("admin.enums.active"), value: "active" },
  { label: t("admin.enums.disabled"), value: "disabled" },
]);

function openAdd() {
  editingRow.value = null;
  form.provider = AI_PROVIDERS[0] ?? "openai";
  form.apiKey = "";
  form.baseUrl = "";
  form.organizationId = "";
  form.region = "";
  form.status = "active";
  form.validate = true;
  formError.value = null;
  isModalOpen.value = true;
}

function openEdit(row: ProductCredentialRow) {
  editingRow.value = row;
  form.provider = row.provider;
  form.apiKey = "";
  form.baseUrl = row.config?.baseUrl ?? "";
  form.organizationId = row.config?.organizationId ?? "";
  form.region = row.config?.region ?? "";
  form.status = row.status;
  form.validate = true;
  formError.value = null;
  isModalOpen.value = true;
}

function buildConfig(): CredentialConfig | null {
  const cfg: CredentialConfig = {};
  if (form.baseUrl.trim()) cfg.baseUrl = form.baseUrl.trim();
  if (form.organizationId.trim())
    cfg.organizationId = form.organizationId.trim();
  if (form.region.trim()) cfg.region = form.region.trim();
  return Object.keys(cfg).length > 0 ? cfg : null;
}

async function submit() {
  saving.value = true;
  formError.value = null;
  try {
    const config = buildConfig();
    if (editingRow.value) {
      const body: Record<string, unknown> = {
        status: form.status,
        config,
        validate: form.validate,
      };
      if (form.apiKey.trim()) body.apiKey = form.apiKey.trim();
      await $fetch(
        `/api/v1/admin/products/${props.productId}/provider-credentials/${editingRow.value.id}/update`,
        {
          method: "POST",
          body,
          headers: admin.authHeaders(),
        },
      );
    } else {
      await $fetch(
        `/api/v1/admin/products/${props.productId}/provider-credentials`,
        {
          method: "POST",
          body: {
            provider: form.provider,
            apiKey: form.apiKey.trim(),
            config,
            status: form.status,
            validate: form.validate,
          },
          headers: admin.authHeaders(),
        },
      );
    }
    await admin.load();
    isModalOpen.value = false;
  } catch (err) {
    formError.value = t(errorMessageKey(err));
  } finally {
    saving.value = false;
  }
}

async function testRow(row: ProductCredentialRow) {
  testingId.value = row.id;
  actionFeedback.value = null;
  try {
    const res = await $fetch<{
      valid: boolean;
      skipped?: boolean;
      errorCode?: string;
    }>(
      `/api/v1/admin/products/${props.productId}/provider-credentials/${row.id}/test`,
      {
        method: "POST",
        headers: admin.authHeaders(),
      },
    );
    actionFeedback.value = {
      id: row.id,
      ok: res.valid,
      message: res.valid
        ? res.skipped
          ? t("admin.providerCredentials.testSkipped")
          : t("admin.providerCredentials.testOk")
        : t(errorMessageKey({ data: { code: res.errorCode } })),
    };
  } catch (err) {
    actionFeedback.value = {
      id: row.id,
      ok: false,
      message: t(errorMessageKey(err)),
    };
  } finally {
    testingId.value = null;
  }
}

async function confirmDelete() {
  if (!deletingRow.value) return;
  deleting.value = true;
  try {
    await $fetch(
      `/api/v1/admin/products/${props.productId}/provider-credentials/${deletingRow.value.id}/delete`,
      {
        method: "POST",
        headers: admin.authHeaders(),
      },
    );
    deletingRow.value = null;
    await admin.load();
  } catch (err) {
    actionFeedback.value = {
      id: deletingRow.value?.id ?? "",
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
    :title="t('admin.providerCredentials.title')"
    :description="t('admin.providerCredentials.description')"
  >
    <template #actions>
      <UButton
        color="primary"
        variant="soft"
        size="xs"
        icon="i-lucide-plus"
        @click="openAdd"
      >
        {{ t("admin.providerCredentials.add") }}
      </UButton>
    </template>

    <div v-if="rows.length === 0" class="text-sm text-muted py-4 text-center">
      {{ t("admin.providerCredentials.empty") }}
    </div>

    <div v-else class="divide-y divide-default">
      <div
        v-for="row in rows"
        :key="row.id"
        class="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
      >
        <div class="space-y-1 min-w-0">
          <div class="flex items-center gap-2 flex-wrap">
            <span class="font-medium text-sm">{{ row.provider }}</span>
            <code class="text-xs px-1.5 py-0.5 rounded bg-muted/50 text-muted">
              {{ row.keyHint }}
            </code>
            <UBadge
              :color="row.status === 'active' ? 'success' : 'neutral'"
              variant="subtle"
              size="xs"
            >
              {{ t(localeKeyFor(adminValues, row.status)) }}
            </UBadge>
            <UBadge color="neutral" variant="outline" size="xs">
              v{{ row.keyVersion }}
            </UBadge>
          </div>
          <div class="text-xs text-muted flex items-center gap-3 flex-wrap">
            <span v-if="row.config?.baseUrl">{{ row.config.baseUrl }}</span>
            <span v-if="row.lastUsedAt">
              {{ t("admin.providerCredentials.lastUsed") }}:
              <AppDateTime :value="row.lastUsedAt" />
            </span>
          </div>
          <p
            v-if="actionFeedback && actionFeedback.id === row.id"
            class="text-xs"
            :class="actionFeedback.ok ? 'text-success' : 'text-error'"
          >
            {{ actionFeedback.message }}
          </p>
        </div>

        <div class="flex items-center gap-1.5 shrink-0">
          <UButton
            color="neutral"
            variant="ghost"
            size="xs"
            icon="i-lucide-activity"
            :loading="testingId === row.id"
            @click="testRow(row)"
          >
            {{ t("admin.providerCredentials.test") }}
          </UButton>
          <UButton
            color="neutral"
            variant="ghost"
            size="xs"
            icon="i-lucide-pencil"
            @click="openEdit(row)"
          >
            {{ t("common.edit") }}
          </UButton>
        </div>
      </div>
    </div>

    <UModal
      v-model:open="isModalOpen"
      :title="
        editingRow
          ? t('admin.providerCredentials.editTitle', {
              provider: editingRow.provider,
            })
          : t('admin.providerCredentials.addTitle')
      "
    >
      <template #body>
        <form
          id="product-provider-credential-form"
          class="space-y-4"
          @submit.prevent="submit"
        >
          <UAlert
            v-if="formError"
            color="error"
            variant="subtle"
            :title="formError"
            icon="i-lucide-alert-circle"
          />
          <UFormField
            v-if="!editingRow"
            :label="t('admin.providerCredentials.provider')"
            required
          >
            <USelect
              v-model="form.provider"
              :items="providerOptions"
              class="w-full"
            />
          </UFormField>
          <UFormField
            :label="t('admin.providerCredentials.apiKey')"
            :hint="
              editingRow
                ? t('admin.providerCredentials.apiKeyRotateHint')
                : undefined
            "
            :required="!editingRow"
          >
            <UInput
              v-model="form.apiKey"
              type="password"
              autocomplete="off"
              class="w-full"
            />
          </UFormField>
          <UFormField :label="t('admin.providerCredentials.baseUrl')">
            <UInput
              v-model="form.baseUrl"
              type="url"
              placeholder="https://api.openai.com/v1"
              class="w-full"
            />
          </UFormField>
          <div class="grid gap-4 sm:grid-cols-2">
            <UFormField :label="t('admin.providerCredentials.organizationId')">
              <UInput v-model="form.organizationId" class="w-full" />
            </UFormField>
            <UFormField :label="t('admin.providerCredentials.region')">
              <UInput v-model="form.region" class="w-full" />
            </UFormField>
          </div>
          <UFormField :label="t('admin.providerCredentials.status')">
            <USelect
              v-model="form.status"
              :items="statusOptions"
              class="w-full"
            />
          </UFormField>
          <UCheckbox
            v-model="form.validate"
            :label="t('admin.providerCredentials.validateBeforeSave')"
          />
        </form>
      </template>
      <template #footer>
        <div
          class="flex w-full items-center gap-2"
          :class="editingRow ? 'justify-between' : 'justify-end'"
        >
          <UButton
            v-if="editingRow"
            color="error"
            variant="ghost"
            icon="i-lucide-trash-2"
            @click="
              deletingRow = editingRow;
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
              form="product-provider-credential-form"
              color="primary"
              :loading="saving"
              :disabled="!editingRow && !form.apiKey.trim()"
            >
              {{ t("common.save") }}
            </UButton>
          </div>
        </div>
      </template>
    </UModal>

    <UModal
      :open="Boolean(deletingRow)"
      :title="t('admin.providerCredentials.deleteTitle')"
      @update:open="
        (open) => {
          if (!open) deletingRow = null;
        }
      "
    >
      <template #body>
        <p class="text-sm text-muted">
          {{
            t("admin.providerCredentials.deleteConfirm", {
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
