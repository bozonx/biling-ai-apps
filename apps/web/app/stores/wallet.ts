import { defineStore } from "pinia";
import {
  dailyUsageSchema,
  meCatalogSchema,
  meEntitlementsSchema,
  operationsSchema,
  walletSchema,
  type DailyUsage,
  type MeCatalog,
  type MeEntitlements,
  type Operation,
  type Wallet,
} from "@billing/contracts";

interface ProductTarget {
  productId?: string;
  productCode?: string;
}

/** Wallet balance, entitlements, and operation history of the signed-in account. */
export const useWalletStore = defineStore("wallet", {
  state: () => ({
    selectedProductId: "" as string,
    selectedProductCode: "" as string,
    requestSeq: 0,
    wallet: null as Wallet | null,
    walletLoading: false,
    walletError: null as unknown,
    entitlements: null as MeEntitlements | null,
    entitlementsLoading: false,
    catalog: null as MeCatalog | null,
    catalogLoading: false,
    catalogError: null as unknown,
    dailyUsage: null as DailyUsage | null,
    dailyUsageDays: 30,
    dailyUsageLoading: false,
    dailyUsageError: null as unknown,
    operations: [] as Operation[],
    operationsLoading: false,
    operationsLoadingMore: false,
    operationsHasMore: false,
    operationsError: null as unknown,
    operationsLoaded: false,
  }),
  getters: {
    available: (state) =>
      state.wallet
        ? availableMilli(state.wallet.balanceMilli, state.wallet.heldMilli)
        : null,
    recentOperations: (state) => state.operations.slice(0, 5),
    activeProductId(state): string | undefined {
      if (state.selectedProductId) return state.selectedProductId;
      if (state.selectedProductCode) {
        const match = useAuthStore().account?.products?.find(
          (p) => p.productCode === state.selectedProductCode,
        );
        return match?.productId;
      }
      return useAuthStore().account?.productId;
    },
    productQuery(state): Record<string, string> | undefined {
      if (state.selectedProductId)
        return { productId: state.selectedProductId };
      if (state.selectedProductCode) {
        const match = useAuthStore().account?.products?.find(
          (p) => p.productCode === state.selectedProductCode,
        );
        return match
          ? { productId: match.productId }
          : { productCode: state.selectedProductCode };
      }
      const fallback = useAuthStore().account?.productId;
      return fallback ? { productId: fallback } : undefined;
    },
  },
  actions: {
    setActiveProduct(target: ProductTarget) {
      const nextId = target.productId ?? "";
      const nextCode = target.productCode ?? "";
      const sameId = nextId === this.selectedProductId;
      const sameCode = nextCode === this.selectedProductCode;
      if (sameId && sameCode) return;

      this.selectedProductId = nextId;
      this.selectedProductCode = nextCode;
      this.requestSeq++;
      this.wallet = null;
      this.walletError = null;
      this.entitlements = null;
      this.catalog = null;
      this.catalogError = null;
      this.dailyUsage = null;
      this.dailyUsageError = null;
      this.operations = [];
      this.operationsHasMore = false;
      this.operationsError = null;
      this.operationsLoaded = false;
    },
    selectProduct(productId: string) {
      if (this.selectedProductId === productId) return;
      this.setActiveProduct({ productId });
      void this.refresh();
    },
    async fetchWallet() {
      const auth = useAuthStore();
      const version = auth.generation;
      const seq = this.requestSeq;
      this.walletLoading = true;
      this.walletError = null;
      try {
        const result = await useApi().get(
          "/me/wallet",
          walletSchema,
          this.productQuery,
        );
        if (version !== auth.generation || seq !== this.requestSeq) return;
        this.wallet = result;
      } catch (error) {
        if (version !== auth.generation || seq !== this.requestSeq) return;
        this.walletError = error;
      } finally {
        if (version === auth.generation && seq === this.requestSeq) {
          this.walletLoading = false;
        }
      }
    },
    async fetchEntitlements() {
      const auth = useAuthStore();
      const version = auth.generation;
      const seq = this.requestSeq;
      this.entitlementsLoading = true;
      try {
        const result = await useApi().get(
          "/me/entitlements",
          meEntitlementsSchema,
          this.productQuery,
        );
        if (version !== auth.generation || seq !== this.requestSeq) return;
        this.entitlements = result;
      } catch {
        if (version !== auth.generation || seq !== this.requestSeq) return;
        this.entitlements = null;
      } finally {
        if (version === auth.generation && seq === this.requestSeq) {
          this.entitlementsLoading = false;
        }
      }
    },
    async fetchOperations() {
      const auth = useAuthStore();
      const version = auth.generation;
      const seq = this.requestSeq;
      this.operationsLoading = true;
      this.operationsError = null;
      try {
        const result = await useApi().get(
          "/me/operations",
          operationsSchema,
          this.productQuery,
        );
        if (version !== auth.generation || seq !== this.requestSeq) return;
        this.operations = result;
        this.operationsHasMore = result.length >= 50;
        this.operationsLoaded = true;
      } catch (error) {
        if (version !== auth.generation || seq !== this.requestSeq) return;
        this.operationsError = error;
      } finally {
        if (version === auth.generation && seq === this.requestSeq) {
          this.operationsLoading = false;
        }
      }
    },
    async loadMoreOperations() {
      const last = this.operations[this.operations.length - 1];
      if (!last || this.operationsLoadingMore) return;
      const auth = useAuthStore();
      const version = auth.generation;
      const seq = this.requestSeq;
      this.operationsLoadingMore = true;
      try {
        const result = await useApi().get("/me/operations", operationsSchema, {
          ...(this.productQuery ?? {}),
          before: last.walletSeq,
        });
        if (version !== auth.generation || seq !== this.requestSeq) return;
        this.operations = [...this.operations, ...result];
        this.operationsHasMore = result.length >= 50;
      } finally {
        if (version === auth.generation && seq === this.requestSeq) {
          this.operationsLoadingMore = false;
        }
      }
    },
    async fetchDailyUsage(days?: number) {
      const targetDays = days ?? this.dailyUsageDays;
      this.dailyUsageDays = targetDays;
      const auth = useAuthStore();
      const version = auth.generation;
      const seq = this.requestSeq;
      this.dailyUsageLoading = true;
      this.dailyUsageError = null;
      try {
        const result = await useApi().get("/me/usage/daily", dailyUsageSchema, {
          ...(this.productQuery ?? {}),
          days: String(targetDays),
        });
        if (version !== auth.generation || seq !== this.requestSeq) return;
        this.dailyUsage = result;
      } catch (error) {
        if (version !== auth.generation || seq !== this.requestSeq) return;
        this.dailyUsageError = error;
      } finally {
        if (version === auth.generation && seq === this.requestSeq) {
          this.dailyUsageLoading = false;
        }
      }
    },
    async fetchCatalog() {
      const auth = useAuthStore();
      const version = auth.generation;
      const seq = this.requestSeq;
      this.catalogLoading = true;
      this.catalogError = null;
      try {
        const result = await useApi().get(
          "/me/catalog",
          meCatalogSchema,
          this.productQuery,
        );
        if (version !== auth.generation || seq !== this.requestSeq) return;
        this.catalog = result;
      } catch (error) {
        if (version !== auth.generation || seq !== this.requestSeq) return;
        this.catalogError = error;
      } finally {
        if (version === auth.generation && seq === this.requestSeq) {
          this.catalogLoading = false;
        }
      }
    },
    refresh() {
      return Promise.all([
        this.fetchWallet(),
        this.fetchEntitlements(),
        this.fetchDailyUsage(),
        this.fetchOperations(),
        this.fetchCatalog(),
      ]);
    },
  },
});
