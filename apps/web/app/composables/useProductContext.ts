import type { AccountProductWallet } from "@billing/contracts";

/** Resolves the active product context from the `/p/:productCode` route. */
export function useProductContext() {
  const route = useRoute();
  const { locale } = useI18n();
  const auth = useAuthStore();
  const wallet = useWalletStore();

  const productCode = computed<string | null>(() => {
    const param = route.params.productCode;
    return typeof param === "string" && param.length > 0 ? param : null;
  });

  const isProductRoute = computed(() => productCode.value !== null);

  const products = computed<AccountProductWallet[]>(
    () => auth.account?.products ?? [],
  );

  const product = computed<AccountProductWallet | null>(() => {
    const code = productCode.value;
    if (!code) return null;
    return products.value.find((p) => p.productCode === code) ?? null;
  });

  const productDisplay = computed(() =>
    resolveProductDisplay(product.value, locale.value),
  );

  const productName = computed<string>(
    () => productDisplay.value.title || productCode.value || "",
  );

  const productIconUrl = computed<string | null>(
    () => productDisplay.value.iconUrl,
  );

  const productDescription = computed<string | null>(
    () => productDisplay.value.shortDescription,
  );

  const productDocsUrl = computed<string | null>(
    () => productDisplay.value.docsUrl,
  );

  const appUrl = computed<string | null>(() => product.value?.appUrl ?? null);

  function syncWalletProduct() {
    if (!productCode.value) return;
    wallet.setActiveProduct({
      productId: product.value?.productId,
      productCode: productCode.value,
    });
  }

  return {
    productCode,
    product,
    products,
    productName,
    productIconUrl,
    productDescription,
    productDocsUrl,
    appUrl,
    isProductRoute,
    syncWalletProduct,
  };
}
