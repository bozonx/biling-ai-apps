type CatalogRow = Record<string, unknown>;

export interface AdminProductRow extends CatalogRow {
  id: string;
  name: string;
  code: string;
  status: string;
  createdAt?: string;
  lateCommitWindowSec?: number;
  settings?: Record<string, unknown>;
  display?: Record<string, unknown>;
}

export function useAdminProduct() {
  const route = useRoute();
  const admin = useAdminStore();

  const productId = computed(() => String(route.params.id || ""));

  const product = computed<AdminProductRow | null>(() => {
    const list = admin.catalog.products as AdminProductRow[] | undefined;
    return (
      list?.find(
        (p) => p.id === productId.value || p.code === productId.value,
      ) ?? null
    );
  });

  const productModalScope = computed(() =>
    product.value?.id
      ? {
          productId: String(product.value.id),
          productCode: product.value.code
            ? String(product.value.code)
            : undefined,
        }
      : undefined,
  );

  const productFeatures = computed(() => {
    if (!product.value?.id) return [];
    const list = admin.catalog.features as CatalogRow[] | undefined;
    return list?.filter((f) => f.productId === product.value?.id) ?? [];
  });

  const productRates = computed(() => {
    if (!product.value?.id) return [];
    const list = admin.catalog.rates as CatalogRow[] | undefined;
    return (
      list
        ?.filter((r) => r.productId === product.value?.id)
        .sort((a, b) => Number(b.version ?? 0) - Number(a.version ?? 0)) ?? []
    );
  });

  const productCreditPacks = computed(() => {
    if (!product.value?.id) return [];
    const list = admin.catalog.creditPacks as CatalogRow[] | undefined;
    return list?.filter((cp) => cp.productId === product.value?.id) ?? [];
  });

  const productPlans = computed(() => {
    if (!product.value?.code) return [];
    const list = admin.catalog.plans as CatalogRow[] | undefined;
    return (
      list?.filter(
        (p) =>
          Array.isArray(p.productScope) &&
          p.productScope.includes(product.value?.code),
      ) ?? []
    );
  });

  const productAiModels = computed(() => {
    if (!product.value?.id) return [];
    const list = admin.catalog.productAiModels as CatalogRow[] | undefined;
    return list?.filter((pm) => pm.productId === product.value?.id) ?? [];
  });

  const productMarkups = computed(() => {
    if (!product.value?.id) return [];
    const list = admin.catalog.markups as CatalogRow[] | undefined;
    return list?.filter((m) => m.productId === product.value?.id) ?? [];
  });

  const productMargins = computed(() => {
    if (!product.value?.id) return [];
    const list = admin.catalog.margin as CatalogRow[] | undefined;
    return list?.filter((mg) => mg.productId === product.value?.id) ?? [];
  });

  const productKeys = computed(() => {
    if (!product.value?.id) return [];
    const list = admin.catalog.keys as CatalogRow[] | undefined;
    return list?.filter((k) => k.productId === product.value?.id) ?? [];
  });

  const productWebhooks = computed(() => {
    if (!product.value?.id) return [];
    const list = admin.catalog.webhookEndpoints as CatalogRow[] | undefined;
    return list?.filter((wh) => wh.productId === product.value?.id) ?? [];
  });

  const productProviderCredentials = computed(() => {
    if (!product.value?.id) return [];
    const list = admin.catalog.productProviderCredentials as
      CatalogRow[] | undefined;
    return list?.filter((c) => c.productId === product.value?.id) ?? [];
  });

  const productLimitPolicies = computed(() => {
    if (!product.value?.id) return [];
    const list = admin.catalog.limitPolicies as CatalogRow[] | undefined;
    return list?.filter((lp) => lp.productId === product.value?.id) ?? [];
  });

  const productQuotaKeys = computed(() => {
    if (!product.value?.id) return [];
    const list = admin.catalog.quotaKeys as CatalogRow[] | undefined;
    return list?.filter((qk) => qk.productId === product.value?.id) ?? [];
  });

  const productEntitlementKeys = computed(() => {
    if (!product.value?.id) return [];
    const list = admin.catalog.entitlementKeys as CatalogRow[] | undefined;
    return list?.filter((ek) => ek.productId === product.value?.id) ?? [];
  });

  return {
    productId,
    product,
    productModalScope,
    productFeatures,
    productRates,
    productCreditPacks,
    productPlans,
    productAiModels,
    productMarkups,
    productMargins,
    productKeys,
    productWebhooks,
    productProviderCredentials,
    productLimitPolicies,
    productQuotaKeys,
    productEntitlementKeys,
  };
}
