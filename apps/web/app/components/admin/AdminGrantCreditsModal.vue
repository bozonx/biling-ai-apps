<script setup lang="ts">
const props = defineProps<{
  accountId: string;
  accountLabel?: string;
}>();

const emit = defineEmits<{
  (e: "success"): void;
}>();

const isOpen = defineModel<boolean>("open", { default: false });

const { t } = useI18n();
const admin = useAdminStore();

const productId = ref("");
const creditRateVersionId = ref("");
const amountMilli = ref(10000);
const formError = ref("");

const productOptions = computed(() => {
  const list = admin.catalog.products as Array<Record<string, any>> | undefined;
  return (list ?? []).map((p) => ({
    label: `${p.name} (${p.code})`,
    value: p.id,
  }));
});

const rateOptions = computed(() => {
  const list = admin.catalog.rates as Array<Record<string, any>> | undefined;
  return (list ?? [])
    .filter((r) => !productId.value || r.productId === productId.value)
    .map((r) => ({
      label: `v${r.version} — ${r.creditValueMicros} µUSD${r.publishedAt ? "" : " (draft)"}`,
      value: r.id,
    }));
});

watch(
  () => isOpen.value,
  (open) => {
    if (open) {
      formError.value = "";
      amountMilli.value = 10000;
      if (!productId.value && productOptions.value.length > 0) {
        productId.value = productOptions.value[0]!.value;
      }
      if (rateOptions.value.length > 0) {
        creditRateVersionId.value = rateOptions.value[0]!.value;
      }
    }
  },
);

watch(
  () => productId.value,
  () => {
    const opts = rateOptions.value;
    if (opts.length > 0) {
      if (!opts.some((o) => o.value === creditRateVersionId.value)) {
        creditRateVersionId.value = opts[0]!.value;
      }
    } else {
      creditRateVersionId.value = "";
    }
  },
);

async function onSubmit() {
  formError.value = "";
  if (!props.accountId || !productId.value || !creditRateVersionId.value) {
    formError.value = t("admin.failed");
    return;
  }
  const ok = await admin.executeAction(
    "credits",
    ["productId", "accountId", "amountMilli", "creditRateVersionId"],
    {
      productId: productId.value,
      accountId: props.accountId,
      amountMilli: String(amountMilli.value),
      creditRateVersionId: creditRateVersionId.value,
    },
  );
  if (ok) {
    isOpen.value = false;
    emit("success");
  } else {
    formError.value = admin.error ? t(admin.error) : t("admin.failed");
  }
}
</script>

<template>
  <AppModal
    v-model:open="isOpen"
    :title="t('admin.accounts.grantCreditsTitle')"
  >
    <form class="space-y-4" @submit.prevent="onSubmit">
      <div
        class="flex flex-wrap items-center gap-2 rounded-lg border border-default p-2.5 bg-muted/15 text-xs text-muted"
      >
        <span class="font-medium">{{ t("admin.fields.accountId") }}:</span>
        <span class="font-mono">{{ accountLabel || accountId }}</span>
      </div>

      <UAlert
        v-if="formError"
        color="error"
        variant="subtle"
        :title="formError"
        icon="i-lucide-alert-circle"
      />

      <UFormField :label="t('admin.fields.productId')">
        <USelect
          v-model="productId"
          :items="productOptions"
          class="w-full"
          :placeholder="t('admin.selectPlaceholder')"
        />
      </UFormField>

      <UFormField :label="t('admin.fields.creditRateVersionId')">
        <USelect
          v-if="rateOptions.length > 0"
          v-model="creditRateVersionId"
          :items="rateOptions"
          class="w-full"
          :placeholder="t('admin.selectPlaceholder')"
        />
        <UInput
          v-else
          v-model="creditRateVersionId"
          placeholder="UUID"
          class="w-full font-mono text-xs"
          required
        />
      </UFormField>

      <UFormField :label="t('admin.fields.amountMilli')">
        <AppNumberInput v-model="amountMilli" :min="1" :step="1000" required />
      </UFormField>

      <div class="flex justify-end gap-2 pt-2">
        <UButton color="neutral" variant="ghost" @click="isOpen = false">
          {{ t("common.cancel") }}
        </UButton>
        <UButton type="submit" color="primary" :loading="admin.busy">
          {{ t("admin.accounts.grantCredits") }}
        </UButton>
      </div>
    </form>
  </AppModal>
</template>
