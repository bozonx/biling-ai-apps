type LifecycleValue = string | boolean;

export function useCatalogLifecycle() {
  const admin = useAdminStore();
  const { t } = useI18n();
  const toast = useToast();

  async function apply(
    id: string,
    action: string,
    field: string,
    current: LifecycleValue,
    next: LifecycleValue,
    allowUndo = true,
  ) {
    const fields =
      field === "deprecated"
        ? ["id", field]
        : ["id", field, "expectedLifecycleValue"];
    const ok = await admin.executeAction(action, fields, {
      id,
      [field]: next,
      expectedLifecycleValue: current,
    });
    if (!ok) {
      toast.add({ title: t(admin.error), color: "error" });
      return;
    }
    toast.add({
      title: t("admin.lifecycle.stateSaved"),
      actions: allowUndo
        ? [
            {
              label: t("admin.lifecycle.undo"),
              onClick: () =>
                void apply(id, action, field, next, current, false),
            },
          ]
        : [],
    });
  }

  return { apply };
}
