<script setup lang="ts">
import { Accessibility, defaultPreset } from "@dnd-kit/dom";
import {
  DragDropProvider,
  type DragEndEvent,
  type DragOverEvent,
} from "@dnd-kit/vue";
import { isSortable } from "@dnd-kit/vue/sortable";

definePageMeta({ layout: "admin" });

const { t } = useI18n();
useHead({ title: () => t("admin.nav.allProducts") });

type Product = { id: string; name: string };

const admin = useAdminStore();
const toast = useToast();
const products = computed(() => (admin.catalog.products ?? []) as Product[]);
const dragPlugins = computed(() => {
  const accessibility = Accessibility.configure({
    screenReaderInstructions: {
      draggable: t("admin.products.dragInstructions"),
    },
    announcements: {
      dragstart: () => t("admin.products.dragStarted"),
      dragover: ({ operation: { source, target } }: DragOverEvent) =>
        isSortable(target) && source?.id !== target.id
          ? t("admin.products.dragPosition", { position: target.index + 1 })
          : undefined,
      dragend: ({ canceled, operation }: DragEndEvent) =>
        canceled || !operation.target
          ? t("admin.products.dragCanceled")
          : t("admin.products.dragEnded"),
    },
  });
  return defaultPreset.plugins.map((plugin) =>
    plugin === Accessibility ? accessibility : plugin,
  );
});
let dragRows: Product[] | undefined;
const tableRevision = ref(0);

function sortableRow(product: Product) {
  return {
    id: product.id,
    label: t("admin.products.reorder", { name: product.name }),
  };
}

function startDrag() {
  dragRows = products.value;
}

async function finishDrag({ operation, canceled }: DragEndEvent) {
  const rows = dragRows;
  dragRows = undefined;
  const { source, target } = operation;
  if (canceled || !isSortable(source) || source.initialIndex === source.index) {
    return;
  }
  if (
    !target ||
    !rows ||
    rows !== products.value ||
    admin.busy ||
    !admin.can("catalog:write")
  ) {
    // dnd-kit moves the DOM during the gesture. Restore the catalog order when the drop is ignored.
    tableRevision.value += 1;
    return;
  }
  const { initialIndex, index } = source;
  const moved = rows[initialIndex];
  if (!moved || moved.id !== source.id || !rows[index]) {
    tableRevision.value += 1;
    return;
  }
  const next = [...rows];
  next.splice(initialIndex, 1);
  next.splice(index, 0, moved);
  try {
    await admin.saveProductOrder(next);
  } catch {
    toast.add({ title: t("admin.products.reorderFailed"), color: "error" });
  }
}
</script>

<template>
  <div class="space-y-6">
    <AppPageHeader
      :title="t('admin.nav.allProducts')"
      :info="t('admin.products.info')"
    />

    <DragDropProvider
      :plugins="dragPlugins"
      @drag-start="startDrag"
      @drag-end="finishDrag"
    >
      <AdminDataTable
        :key="tableRevision"
        section="products"
        :rows="products"
        :can-edit="false"
        :can-delete="false"
        :sortable-row="admin.can('catalog:write') ? sortableRow : undefined"
        :sorting-disabled="admin.busy"
      />
    </DragDropProvider>
  </div>
</template>
