import { defineStore } from "pinia";
import { accountContextSchema, type AccountContext } from "@billing/contracts";

export type SignInMethod = "oidc" | "dev";

interface AuthSessionResponse {
  authenticated: boolean;
  mode: "oidc" | null;
  oidcEnabled: boolean;
  devEnabled: boolean;
}

const METHOD_KEY = "billing.signInMethod";

function readMethod(): "dev" | null {
  try {
    return localStorage.getItem(METHOD_KEY) === "dev" ? "dev" : null;
  } catch {
    return null;
  }
}

function writeMethod(method: "dev" | null) {
  try {
    if (method) localStorage.setItem(METHOD_KEY, method);
    else localStorage.removeItem(METHOD_KEY);
  } catch {
    // Storage may be unavailable (private mode); the session then lasts one tab.
  }
}

/**
 * Who is signed in: supports OIDC BFF session (Redis + HttpOnly cookie)
 * and the local developer account when DEV_ACCOUNT_ENABLED=true.
 */
export const useAuthStore = defineStore("auth", () => {
  const config = useRuntimeConfig();
  const account = ref<AccountContext | null>(null);
  const method = ref<SignInMethod | null>(null);
  const oidcEnabled = ref(false);
  const devEnabled = ref(config.public.devLoginEnabled === true);
  const resolved = ref(false);
  const restoreError = ref<unknown>(null);
  const generation = ref(0);
  let pending: Promise<AccountContext | null> | null = null;

  const isSignedIn = computed(() => account.value !== null);

  async function fetchSessionStatus(): Promise<AuthSessionResponse | null> {
    try {
      return await $fetch<AuthSessionResponse>("/auth/session");
    } catch {
      return null;
    }
  }

  async function fetchAccount(): Promise<AccountContext> {
    try {
      return await useApi().get("/me", accountContextSchema);
    } catch (cause) {
      const error = toApiError(cause);
      // 404 means the API has the developer account switched off.
      throw error.status === 404
        ? new ApiError("DEV_LOGIN_UNAVAILABLE", 404)
        : error;
    }
  }

  /** Restores the session once per app load; later calls reuse the answer. */
  function resolve(force = false): Promise<AccountContext | null> {
    if (resolved.value && !force) return Promise.resolve(account.value);
    pending ??= Promise.resolve().then(async () => {
      const version = generation.value;
      restoreError.value = null;

      const session = await fetchSessionStatus();
      if (session) {
        oidcEnabled.value = session.oidcEnabled;
        devEnabled.value =
          session.devEnabled || config.public.devLoginEnabled === true;
      }

      const activeMethod: SignInMethod | null = session?.authenticated
        ? "oidc"
        : readMethod();
      method.value = activeMethod;

      try {
        const result = activeMethod ? await fetchAccount() : null;
        if (version === generation.value) account.value = result;
      } catch (cause) {
        if (version !== generation.value) return null;
        account.value = null;
        const error = toApiError(cause);
        if ([401, 403, 404].includes(error.status ?? 0)) {
          method.value = null;
          if (activeMethod === "dev") writeMethod(null);
        } else {
          restoreError.value = error;
        }
      } finally {
        resolved.value = true;
        pending = null;
      }
      return account.value;
    });
    return pending;
  }

  function signInSso(redirect = "/") {
    window.location.assign(
      `/auth/login?redirect=${encodeURIComponent(redirect)}`,
    );
  }

  async function signInDev() {
    try {
      await $fetch("/auth/logout", { method: "POST" });
    } catch {
      // Ignore if no OIDC BFF session exists.
    }
    account.value = await fetchAccount();
    method.value = "dev";
    resolved.value = true;
    writeMethod("dev");
  }

  async function updateProfile(payload: {
    displayName?: string | null;
    email?: string | null;
    country?: string | null;
    locale?: string;
  }) {
    const updated = await useApi().request(
      "/me/profile",
      accountContextSchema,
      { method: "POST", body: payload },
    );
    account.value = updated;
    return updated;
  }

  async function signOut() {
    const wasOidc = method.value === "oidc";
    generation.value++;
    restoreError.value = null;
    account.value = null;
    method.value = null;
    writeMethod(null);
    useWalletStore().$reset();

    if (wasOidc) {
      try {
        const result = await $fetch<{ logoutUrl?: string | null }>(
          "/auth/logout",
          { method: "POST" },
        );
        if (result?.logoutUrl) {
          window.location.assign(result.logoutUrl);
          return;
        }
      } catch {
        // Fall back to local redirect if remote logout fails.
      }
    }

    await navigateTo("/login");
  }

  return {
    account,
    method,
    oidcEnabled,
    devEnabled,
    resolved,
    restoreError,
    generation,
    isSignedIn,
    resolve,
    signInSso,
    signInDev,
    updateProfile,
    signOut,
  };
});
