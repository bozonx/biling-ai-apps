<script setup lang="ts">
import { getAdminPlanPath } from "~/utils/admin-navigation";

definePageMeta({ layout: "admin" });

const route = useRoute();
const admin = useAdminStore();

const planId = computed(() => String(route.params.id || ""));
const redirected = ref(false);

watchEffect(() => {
  if (redirected.value) return;
  const plans = admin.catalog.plans as Array<Record<string, any>> | undefined;
  const products = admin.catalog.products as
    Array<{ id?: string; code?: string }> | undefined;
  if (!Array.isArray(plans)) return;

  const found = plans.find(
    (p) => p.id === planId.value || p.code === planId.value,
  );
  if (found) {
    redirected.value = true;
    const target =
      getAdminPlanPath(
        found as { id?: string; kind?: string; productScope?: string[] },
        products,
      ) ?? "/admin/bundles";
    void navigateTo(target, { replace: true });
  } else if (plans.length > 0 || !admin.busy) {
    redirected.value = true;
    void navigateTo("/admin/bundles", { replace: true });
  }
});
</script>

<template>
  <div />
</template>
