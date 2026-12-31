import type { AccountProductWallet } from "@billing/contracts";

/** Resolves the active product context from the `/p/:productCode` route. */
export function useProductContext() {
  const route = useRoute();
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

  const productName = computed<string>(
    () => product.value?.productName ?? productCode.value ?? "",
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
    appUrl,
    isProductRoute,
    syncWalletProduct,
  };
}
