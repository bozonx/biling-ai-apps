<script setup lang="ts">
const props = defineProps<{
  accountId: string;
  accountLabel?: string;
  initialProductId?: string;
  lockedProductId?: string;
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
const kind = ref<"compensation" | "promo">("compensation");
const reason = ref("");
const expiresAt = ref("");
const formError = ref("");

const kindOptions = computed(() => [
  {
    label: t("admin.accounts.grantKindCompensation"),
    value: "compensation",
  },
  {
    label: t("admin.accounts.grantKindPromo"),
    value: "promo",
  },
]);

const isProductLocked = computed(() => Boolean(props.lockedProductId));

const productOptions = computed(() => {
  const list = admin.catalog.products as Array<Record<string, any>> | undefined;
  return (list ?? []).map((p) => ({
    label: `${p.name} (${p.code})`,
    value: String(p.id),
  }));
});

const lockedProductLabel = computed(() => {
  if (!props.lockedProductId) return "";
  const found = productOptions.value.find(
    (o) => o.value === props.lockedProductId,
  );
  return found?.label ?? props.lockedProductId;
});

const rateOptions = computed(() => {
  if (!productId.value) return [];
  const list = admin.catalog.rates as Array<Record<string, any>> | undefined;
  return (list ?? [])
    .filter((r) => r.productId === productId.value)
    .sort((a, b) => {
      const aPub = a.publishedAt ? 1 : 0;
      const bPub = b.publishedAt ? 1 : 0;
      if (aPub !== bPub) return bPub - aPub;
      return Number(b.version ?? 0) - Number(a.version ?? 0);
    })
    .map((r) => ({
      label: `v${r.version} — ${r.creditValueMicros} µUSD${r.publishedAt ? "" : " (draft)"}`,
      value: String(r.id),
    }));
});

function selectDefaultRate() {
  const opts = rateOptions.value;
  if (opts.length > 0) {
    if (!opts.some((o) => o.value === creditRateVersionId.value)) {
      creditRateVersionId.value = opts[0]!.value;
    }
  } else {
    creditRateVersionId.value = "";
  }
}

watch(
  () => isOpen.value,
  (open) => {
    if (open) {
      formError.value = "";
      amountMilli.value = 10000;
      kind.value = "compensation";
      reason.value = "";
      expiresAt.value = "";
      if (props.lockedProductId) {
        productId.value = props.lockedProductId;
      } else if (props.initialProductId) {
        productId.value = props.initialProductId;
      } else {
        productId.value = "";
      }
      selectDefaultRate();
    }
  },
);

watch(
  () => productId.value,
  () => {
    selectDefaultRate();
  },
);

const canSubmit = computed(() =>
  Boolean(
    props.accountId &&
    productId.value &&
    creditRateVersionId.value &&
    amountMilli.value > 0,
  ),
);

async function onSubmit() {
  formError.value = "";
  if (!canSubmit.value) {
    formError.value = t("admin.failed");
    return;
  }
  const parsedExpiresAt = expiresAt.value
    ? new Date(expiresAt.value).toISOString()
    : undefined;
  const ok = await admin.executeAction(
    "credits",
    [
      "productId",
      "accountId",
      "amountMilli",
      "creditRateVersionId",
      "kind",
      "reason",
      "expiresAt",
    ],
    {
      productId: productId.value,
      accountId: props.accountId,
      amountMilli: String(amountMilli.value),
      creditRateVersionId: creditRateVersionId.value,
      kind: kind.value,
      reason: reason.value.trim() || undefined,
      expiresAt: parsedExpiresAt,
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

      <UFormField :label="t('admin.fields.productId')" required>
        <div
          v-if="isProductLocked"
          class="rounded-md border border-default bg-muted/30 px-3 py-2 text-sm font-medium"
        >
          {{ lockedProductLabel }}
        </div>
        <USelect
          v-else
          v-model="productId"
          :items="productOptions"
          class="w-full"
          :placeholder="t('admin.selectPlaceholder')"
        />
      </UFormField>

      <UFormField :label="t('admin.fields.creditRateVersionId')" required>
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
          :disabled="!productId"
          required
        />
      </UFormField>

      <UFormField :label="t('admin.fields.amountMilli')" required>
        <AppNumberInput v-model="amountMilli" :min="1" :step="1" required />
      </UFormField>

      <UFormField :label="t('admin.accounts.grantKind')" required>
        <USelect v-model="kind" :items="kindOptions" class="w-full" />
      </UFormField>

      <UFormField :label="t('admin.accounts.reason')">
        <UInput
          v-model="reason"
          :placeholder="t('admin.accounts.grantReasonPlaceholder')"
          class="w-full"
        />
      </UFormField>

      <UFormField
        :label="t('admin.accounts.expiresAt')"
        :hint="t('admin.accounts.grantExpiresAtHint')"
      >
        <UInput v-model="expiresAt" type="datetime-local" class="w-full" />
      </UFormField>

      <div class="flex justify-end gap-2 pt-2">
        <UButton color="neutral" variant="ghost" @click="isOpen = false">
          {{ t("common.cancel") }}
        </UButton>
        <UButton
          type="submit"
          color="primary"
          :loading="admin.busy"
          :disabled="!canSubmit"
        >
          {{ t("admin.accounts.grantCredits") }}
        </UButton>
      </div>
    </form>
  </AppModal>
</template>
