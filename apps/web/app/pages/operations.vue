<script setup lang="ts">
const auth = useAuthStore();
const target = computed(() => {
  const code = defaultProductCode(auth.account);
  return code ? `/p/${encodeURIComponent(code)}/operations` : "/";
});
await navigateTo(target.value, { replace: true });
</script>

<template><div /></template>
