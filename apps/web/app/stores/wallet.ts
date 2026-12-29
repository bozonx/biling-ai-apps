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

/** Wallet balance, entitlements, and operation history of the signed-in account. */
export const useWalletStore = defineStore("wallet", {
  state: () => ({
    selectedProductId: "" as string,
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
      return useAuthStore().account?.productId;
    },
  },
  actions: {
    selectProduct(productId: string) {
      if (this.selectedProductId === productId) return;
      this.selectedProductId = productId;
      this.operations = [];
      this.operationsHasMore = false;
      this.catalog = null;
      this.catalogError = null;
      void this.refresh();
    },
    async fetchWallet() {
      const auth = useAuthStore();
      const version = auth.generation;
      this.walletLoading = true;
      this.walletError = null;
      try {
        const productId = this.activeProductId;
        const result = await useApi().get(
          "/me/wallet",
          walletSchema,
          productId ? { productId } : undefined,
        );
        if (version !== auth.generation) return;
        this.wallet = result;
      } catch (error) {
        if (version !== auth.generation) return;
        this.walletError = error;
      } finally {
        if (version === auth.generation) this.walletLoading = false;
      }
    },
    async fetchEntitlements() {
      const auth = useAuthStore();
      const version = auth.generation;
      this.entitlementsLoading = true;
      try {
        const productId = this.activeProductId;
        const result = await useApi().get(
          "/me/entitlements",
          meEntitlementsSchema,
          productId ? { productId } : undefined,
        );
        if (version !== auth.generation) return;
        this.entitlements = result;
      } catch {
        if (version !== auth.generation) return;
        this.entitlements = null;
      } finally {
        if (version === auth.generation) this.entitlementsLoading = false;
      }
    },
    async fetchOperations() {
      const auth = useAuthStore();
      const version = auth.generation;
      this.operationsLoading = true;
      this.operationsError = null;
      try {
        const productId = this.activeProductId;
        const result = await useApi().get(
          "/me/operations",
          operationsSchema,
          productId ? { productId } : undefined,
        );
        if (version !== auth.generation) return;
        this.operations = result;
        this.operationsHasMore = result.length >= 50;
        this.operationsLoaded = true;
      } catch (error) {
        if (version !== auth.generation) return;
        this.operationsError = error;
      } finally {
        if (version === auth.generation) this.operationsLoading = false;
      }
    },
    async loadMoreOperations() {
      const last = this.operations[this.operations.length - 1];
      if (!last || this.operationsLoadingMore) return;
      const auth = useAuthStore();
      const version = auth.generation;
      this.operationsLoadingMore = true;
      try {
        const productId = this.activeProductId;
        const result = await useApi().get("/me/operations", operationsSchema, {
          ...(productId ? { productId } : {}),
          before: last.walletSeq,
        });
        if (version !== auth.generation) return;
        this.operations = [...this.operations, ...result];
        this.operationsHasMore = result.length >= 50;
      } finally {
        if (version === auth.generation) this.operationsLoadingMore = false;
      }
    },
    async fetchDailyUsage(days?: number) {
      const targetDays = days ?? this.dailyUsageDays;
      this.dailyUsageDays = targetDays;
      const auth = useAuthStore();
      const version = auth.generation;
      this.dailyUsageLoading = true;
      this.dailyUsageError = null;
      try {
        const productId = this.activeProductId;
        const result = await useApi().get("/me/usage/daily", dailyUsageSchema, {
          ...(productId ? { productId } : {}),
          days: String(targetDays),
        });
        if (version !== auth.generation) return;
        this.dailyUsage = result;
      } catch (error) {
        if (version !== auth.generation) return;
        this.dailyUsageError = error;
      } finally {
        if (version === auth.generation) this.dailyUsageLoading = false;
      }
    },
    async fetchCatalog() {
      const auth = useAuthStore();
      const version = auth.generation;
      this.catalogLoading = true;
      this.catalogError = null;
      try {
        const productId = this.activeProductId;
        const result = await useApi().get(
          "/me/catalog",
          meCatalogSchema,
          productId ? { productId } : undefined,
        );
        if (version !== auth.generation) return;
        this.catalog = result;
      } catch (error) {
        if (version !== auth.generation) return;
        this.catalogError = error;
      } finally {
        if (version === auth.generation) this.catalogLoading = false;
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
