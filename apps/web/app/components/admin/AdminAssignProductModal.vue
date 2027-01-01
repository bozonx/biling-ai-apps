<script setup lang="ts">
export interface EditableAssignedProduct {
  productId: string;
  name: string;
  code: string;
  isActive: boolean;
  requires?: unknown;
}

const props = defineProps<{
  modelId: string;
  editProduct?: EditableAssignedProduct | null;
}>();

const emit = defineEmits<{
  (e: "success"): void;
  (e: "delete"): void;
}>();

const isOpen = defineModel<boolean>("open", { default: false });
const { t } = useI18n();
const admin = useAdminStore();

const isSubmitting = ref(false);
const formError = ref("");

const productId = ref("");
const isActive = ref(true);
const requiresText = ref("{}");

const isEditMode = computed(() => Boolean(props.editProduct));

const availableProducts = computed(() => {
  const allProds = (admin.catalog.products ?? []) as Array<{
    id: string;
    name: string;
    code: string;
  }>;
  const currentAssigned = (
    (admin.catalog.productAiModels ?? []) as Array<{
      productId: string;
      modelId: string;
    }>
  ).filter((pm) => pm.modelId === props.modelId);

  const assignedIds = new Set(currentAssigned.map((pr) => pr.productId));
  return allProds.filter((p) => !assignedIds.has(p.id));
});

const productOptions = computed(() => {
  return availableProducts.value.map((p) => ({
    label: `${p.name} (${p.code})`,
    value: p.id,
  }));
});

function formatRequiresForEdit(requires: unknown): string {
  if (!requires || typeof requires !== "object" || Array.isArray(requires)) {
    return "{}";
  }
  return JSON.stringify(requires, null, 2);
}

watch(
  () => [isOpen.value, props.editProduct] as const,
  ([open]) => {
    if (open) {
      formError.value = "";
      if (props.editProduct) {
        productId.value = props.editProduct.productId;
        isActive.value = props.editProduct.isActive;
        requiresText.value = formatRequiresForEdit(props.editProduct.requires);
      } else {
        isActive.value = true;
        requiresText.value = "{}";
        productId.value = productOptions.value[0]?.value || "";
      }
    }
  },
  { immediate: true },
);

async function onSubmit() {
  if (!isEditMode.value && !productId.value) {
    formError.value = t("admin.routes.errors.selectProduct");
    return;
  }

  let parsedRequires: Record<string, unknown> = {};
  const trimmed = requiresText.value.trim();
  if (trimmed) {
    try {
      const parsed = JSON.parse(trimmed);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        formError.value = t("admin.routes.errors.invalidRequiresJson");
        return;
      }
      parsedRequires = parsed as Record<string, unknown>;
    } catch {
      formError.value = t("admin.routes.errors.invalidRequiresJson");
      return;
    }
  }

  formError.value = "";
  isSubmitting.value = true;

  try {
    let success = false;
    if (isEditMode.value && props.editProduct) {
      success = await admin.updateEntity(
        "productAiModel",
        "",
        ["isActive", "requires"],
        {
          isActive: isActive.value,
          requires: parsedRequires,
        },
        {
          productId: props.editProduct.productId,
          modelId: props.modelId,
        },
      );
    } else {
      success = await admin.executeAction(
        "productAiModel",
        ["productId", "modelId", "isActive", "requires"],
        {
          productId: productId.value,
          modelId: props.modelId,
          isActive: isActive.value,
          requires: parsedRequires,
        },
      );
    }

    if (!success) {
      formError.value = admin.error ? t(admin.error) : t("admin.failed");
      isSubmitting.value = false;
      return;
    }

    isOpen.value = false;
    emit("success");
  } catch (err: unknown) {
    formError.value = t(errorMessageKey(err));
  } finally {
    isSubmitting.value = false;
  }
}
</script>

<template>
  <AppModal
    v-model:open="isOpen"
    :title="
      isEditMode
        ? t('admin.routes.editAssignedProductTitle')
        : t('admin.routes.assignProductTitle')
    "
    :ui="{ content: 'sm:max-w-lg' }"
  >
    <form class="space-y-4" @submit.prevent="onSubmit">
      <UAlert
        v-if="formError"
        color="error"
        variant="subtle"
        :title="formError"
        icon="i-lucide-alert-circle"
      />

      <div
        v-if="!isEditMode && productOptions.length === 0"
        class="py-4 text-center text-sm text-muted"
      >
        {{ t("admin.routes.allProductsAssigned") }}
      </div>

      <div v-else class="space-y-4">
        <UFormField
          v-if="!isEditMode"
          :label="t('admin.fields.productId')"
          required
        >
          <USelect
            v-model="productId"
            :items="productOptions"
            class="w-full"
            :placeholder="t('admin.selectPlaceholder')"
          />
        </UFormField>

        <div
          v-else-if="editProduct"
          class="flex items-center gap-2 rounded-lg border border-default bg-muted/20 px-3 py-2 text-sm"
        >
          <UIcon name="i-lucide-package" class="size-4 text-muted" />
          <span class="font-semibold">{{ editProduct.name }}</span>
          <span class="text-xs text-muted font-mono"
            >({{ editProduct.code }})</span
          >
        </div>

        <UFormField
          :label="t('admin.fields.requires')"
          :help="t('admin.routes.requiresHelp')"
        >
          <AdminRequirementsEditor
            v-model="requiresText"
            :product-id="productId"
          />
        </UFormField>

        <div
          class="flex items-center justify-between rounded-lg border border-default p-3"
        >
          <div>
            <div class="text-xs font-semibold">
              {{ t("admin.fields.isActive") }}
            </div>
            <div class="text-xs text-muted">
              {{ t("admin.routes.enableForProductDesc") }}
            </div>
          </div>
          <USwitch v-model="isActive" />
        </div>
      </div>

      <div
        class="flex items-center gap-2 pt-2 border-t border-default"
        :class="isEditMode ? 'justify-between' : 'justify-end'"
      >
        <UButton
          v-if="isEditMode"
          type="button"
          color="error"
          variant="ghost"
          size="sm"
          icon="i-lucide-trash-2"
          @click="
            isOpen = false;
            emit('delete');
          "
        >
          {{ t("common.delete") }}
        </UButton>
        <div class="flex items-center gap-2">
          <UButton
            color="neutral"
            variant="outline"
            size="sm"
            @click="isOpen = false"
          >
            {{ t("common.cancel") }}
          </UButton>
          <UButton
            v-if="isEditMode || productOptions.length > 0"
            type="submit"
            color="primary"
            size="sm"
            :loading="isSubmitting"
          >
            {{ isEditMode ? t("common.save") : t("common.confirm") }}
          </UButton>
        </div>
      </div>
    </form>
  </AppModal>
</template>
