<script setup lang="ts">
definePageMeta({ layout: "admin" });

const route = useRoute();
</script>

<template>
  <AdminPlanDetail
    :plan-id="String(route.params.planId || '')"
    mode="product"
    :product-id="String(route.params.id || '')"
  />
</template>
