import { errorMessageKey } from "~/utils/api-error";
import { defineStore } from "pinia";
import { EMPTY_SELECT_VALUE } from "~/utils/admin-field-config";

const TOKEN_KEY = "billing.adminToken";

function readStoredToken(): string {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? "";
  } catch {
    return "";
  }
}

function writeStoredToken(token: string | null) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    // Storage may be unavailable (e.g. private browsing mode)
  }
}

export type AdminAuthMode = "oidc" | "token" | "dev";

interface AdminSessionResponse {
  authenticated: boolean;
  mode: "oidc" | null;
  oidcEnabled: boolean;
  devEnabled: boolean;
}

export const useAdminStore = defineStore("admin", () => {
  const config = useRuntimeConfig();
  const devEnabled = ref(config.public.devLoginEnabled === true);
  const oidcEnabled = ref(false);

  const initialToken = readStoredToken();
  const token = ref(initialToken);
  const tokenInput = ref(initialToken);
  const authMode = ref<AdminAuthMode | null>(
    initialToken ? (initialToken === "dev-admin" ? "dev" : "token") : null,
  );
  const busy = ref(false);
  const error = ref("");
  const secret = ref("");
  const catalog = ref<Record<string, unknown[]>>({});
  const staffMe = ref<{
    identityId: string;
    displayName: string | null;
    roles: string[];
    permissions: string[];
  } | null>(null);
  const resolved = ref(false);

  const hasCredential = computed(
    () => authMode.value === "oidc" || Boolean(token.value),
  );

  const isAuthenticated = computed(
    () => hasCredential.value && Object.keys(catalog.value).length > 0,
  );

  function authHeaders(): Record<string, string> {
    if (authMode.value === "oidc" || !token.value) return {};
    return { Authorization: `Bearer ${token.value}` };
  }

  async function fetchSessionStatus(): Promise<AdminSessionResponse | null> {
    try {
      return await $fetch<AdminSessionResponse>("/auth/admin/session");
    } catch {
      return null;
    }
  }

  function can(permission: string): boolean {
    if (staffMe.value === null) return true;
    return staffMe.value.permissions.includes(permission);
  }

  function hasRole(role: string): boolean {
    return staffMe.value?.roles.includes(role) ?? false;
  }

  const pending = { fingerprint: "", key: "" };

  async function request(path: string, body?: Record<string, unknown>) {
    if (body) {
      const fingerprint = JSON.stringify(body);
      if (pending.fingerprint !== fingerprint) {
        pending.fingerprint = fingerprint;
        pending.key = crypto.randomUUID();
      }
    }
    return $fetch<Record<string, unknown>>(`/api/v1/admin/${path}`, {
      method: body ? "POST" : "GET",
      body,
      headers: {
        ...authHeaders(),
        ...(body ? { "Idempotency-Key": pending.key } : {}),
      },
    });
  }

  async function load(): Promise<boolean> {
    if (!hasCredential.value) return false;
    busy.value = true;
    error.value = "";
    try {
      const cat = (await request("catalog")) as Record<string, unknown[]>;
      try {
        staffMe.value = await $fetch<{
          identityId: string;
          displayName: string | null;
          roles: string[];
          permissions: string[];
        }>("/api/v1/admin/me", {
          headers: authHeaders(),
        });
      } catch {
        staffMe.value = null;
      }
      if (can("analytics:read")) {
        try {
          const rows = await $fetch<
            {
              productId: string;
              modelId: string | null;
              provider: string | null;
              model: string | null;
              _sum: {
                creditsChargedMilli: string | null;
                costNanos: string | null;
              };
              _count: number;
              valueNanos: string | null;
              marginNanos: string | null;
            }[]
          >("/api/v1/admin/margin", {
            headers: authHeaders(),
          });
          cat.margin = rows.map((row) => ({
            ...row,
            creditsChargedMilli: row._sum.creditsChargedMilli ?? "0",
            costNanos: row._sum.costNanos ?? "0",
            requests: row._count,
          }));
        } catch {
          // margin is optional in some configurations or test environments
        }
      }
      catalog.value = cat;
      if (authMode.value !== "oidc" && token.value) {
        writeStoredToken(token.value);
      }
      return true;
    } catch {
      error.value = localeKey("admin.failed");
      // Clear token on authorization failure
      writeStoredToken(null);
      token.value = "";
      authMode.value = null;
      catalog.value = {};
      staffMe.value = null;
      return false;
    } finally {
      busy.value = false;
      resolved.value = true;
    }
  }

  function signInSso(redirect = "/admin") {
    window.location.assign(
      `/auth/admin/login?redirect=${encodeURIComponent(redirect)}`,
    );
  }

  async function clearOidcCookieQuietly() {
    try {
      await $fetch("/auth/admin/logout", { method: "POST" });
    } catch {
      // Ignore if there is no active BFF session or route is mocked.
    }
  }

  async function signInWithToken(inputVal?: string) {
    const raw = inputVal !== undefined ? inputVal : tokenInput.value;
    token.value = raw.trim();
    if (!hasCredential.value) return false;
    await clearOidcCookieQuietly();
    authMode.value = token.value === "dev-admin" ? "dev" : "token";
    return await load();
  }

  async function signInDev() {
    await clearOidcCookieQuietly();
    token.value = "dev-admin";
    tokenInput.value = "dev-admin";
    authMode.value = "dev";
    return await load();
  }

  async function disconnect() {
    const wasOidc = authMode.value === "oidc";
    token.value = "";
    tokenInput.value = "";
    authMode.value = null;
    secret.value = "";
    catalog.value = {};
    staffMe.value = null;
    error.value = "";
    writeStoredToken(null);
    if (wasOidc) {
      try {
        const result = await $fetch<{ logoutUrl?: string | null }>(
          "/auth/admin/logout",
          { method: "POST" },
        );
        if (result?.logoutUrl) {
          window.location.assign(result.logoutUrl);
          return;
        }
      } catch {
        // Ignore remote logout errors and keep local state cleared.
      }
    }
  }

  async function executeAction(
    actionName: string,
    fieldNames: string[],
    fieldValues: Record<string, unknown>,
  ): Promise<boolean> {
    busy.value = true;
    error.value = "";
    secret.value = "";
    try {
      const body: Record<string, unknown> = {};
      for (const field of fieldNames) {
        const val = fieldValues[field];
        if (
          val === undefined ||
          val === null ||
          val === "" ||
          val === EMPTY_SELECT_VALUE
        ) {
          continue;
        }
        body[field] = [
          "version",
          "creditGrantIntervalCount",
          "defaultHoldTtlSec",
          "lateCommitWindowSec",
          "validityDays",
          "contextWindowTokens",
          "maxOutputTokens",
        ].includes(field)
          ? Number(val)
          : [
                "isActive",
                "keepOnReadOnly",
                "canUseImages",
                "canUseTools",
                "supportsReasoning",
              ].includes(field)
            ? val === true || val === "true"
            : ["scopes", "productScope", "enumValues", "events"].includes(field)
              ? Array.isArray(val)
                ? val
                : typeof val === "string"
                  ? val
                      .split(",")
                      .map((v) => v.trim())
                      .filter(Boolean)
                  : val
              : [
                    "creditGrants",
                    "entitlements",
                    "items",
                    "limits",
                    "tiers",
                    "requires",
                    "overPolicy",
                    "settings",
                    "display",
                  ].includes(field)
                ? typeof val === "object"
                  ? val
                  : JSON.parse(String(val))
                : typeof val === "number"
                  ? String(val)
                  : val;
      }
      if (actionName !== "credits") body.action = actionName;
      const result = await request(
        actionName === "credits" ? "credits" : "catalog",
        body,
      );
      pending.fingerprint = "";
      secret.value = typeof result.secret === "string" ? result.secret : "";
      await load();
      return true;
    } catch {
      error.value = localeKey("admin.failed");
      return false;
    } finally {
      busy.value = false;
    }
  }

  async function updateEntity(
    actionName: string,
    id: string,
    fieldNames: string[],
    fieldValues: Record<string, unknown>,
    extra?: Record<string, unknown>,
  ): Promise<boolean> {
    busy.value = true;
    error.value = "";
    try {
      const body: Record<string, unknown> = {
        action: `update${actionName.charAt(0).toUpperCase()}${actionName.slice(1)}`,
        ...(id ? { id } : {}),
        ...(extra ?? {}),
      };
      for (const field of fieldNames) {
        const val = fieldValues[field];
        if (
          val === undefined ||
          val === null ||
          val === "" ||
          val === EMPTY_SELECT_VALUE
        ) {
          continue;
        }
        if (
          [
            "isActive",
            "keepOnReadOnly",
            "canUseImages",
            "canUseTools",
            "supportsReasoning",
          ].includes(field)
        ) {
          body[field] = val === true || val === "true";
        } else if (
          [
            "version",
            "creditGrantIntervalCount",
            "defaultHoldTtlSec",
            "lateCommitWindowSec",
            "validityDays",
            "contextWindowTokens",
            "maxOutputTokens",
          ].includes(field)
        ) {
          body[field] = Number(val);
        } else if (
          ["scopes", "productScope", "enumValues", "events"].includes(field)
        ) {
          body[field] = Array.isArray(val)
            ? val
            : typeof val === "string"
              ? val
                  .split(",")
                  .map((v) => v.trim())
                  .filter(Boolean)
              : val;
        } else if (
          [
            "creditGrants",
            "entitlements",
            "items",
            "limits",
            "tiers",
            "requires",
            "overPolicy",
            "settings",
            "display",
          ].includes(field)
        ) {
          body[field] = typeof val === "object" ? val : JSON.parse(String(val));
        } else if (typeof val === "number") {
          body[field] = String(val);
        } else {
          body[field] = val;
        }
      }
      await request("catalog", body);
      pending.fingerprint = "";
      await load();
      return true;
    } catch {
      error.value = localeKey("admin.failed");
      return false;
    } finally {
      busy.value = false;
    }
  }

  async function deleteEntity(
    target: string,
    id?: string,
    extra?: { productId?: string; modelId?: string },
  ): Promise<boolean> {
    busy.value = true;
    error.value = "";
    try {
      await request("catalog", {
        action: "delete",
        target,
        ...(id ? { id } : {}),
        ...(extra ?? {}),
      });
      pending.fingerprint = "";
      await load();
      return true;
    } catch {
      error.value = localeKey("admin.failed");
      return false;
    } finally {
      busy.value = false;
    }
  }

  async function fetchAccounts(
    q?: string,
    filters?: { status?: string; reviewFlag?: string; planVersionId?: string },
  ) {
    if (!hasCredential.value) return [];
    const params = new URLSearchParams();
    if (q?.trim()) params.set("q", q.trim());
    if (filters?.status && filters.status !== "all")
      params.set("status", filters.status);
    if (filters?.reviewFlag && filters.reviewFlag !== "all")
      params.set("reviewFlag", filters.reviewFlag);
    if (filters?.planVersionId)
      params.set("planVersionId", filters.planVersionId);
    const qs = params.toString();
    return $fetch<Array<Record<string, unknown>>>(
      `/api/v1/admin/accounts${qs ? `?${qs}` : ""}`,
      {
        headers: authHeaders(),
      },
    );
  }

  async function createAccount(payload: {
    email?: string | null;
    displayName?: string | null;
    country?: string | null;
    locale?: string;
  }) {
    if (!hasCredential.value) return null;
    return $fetch<Record<string, unknown>>("/api/v1/admin/accounts", {
      method: "POST",
      body: payload,
      headers: authHeaders(),
    });
  }

  async function fetchAccountDetail(accountId: string) {
    if (!hasCredential.value) return null;
    return $fetch<Record<string, unknown>>(
      `/api/v1/admin/accounts/${encodeURIComponent(accountId)}`,
      {
        headers: authHeaders(),
      },
    );
  }

  async function updateAccount(
    accountId: string,
    payload: {
      status?: "active" | "suspended";
      reviewFlag?: boolean;
      email?: string | null;
      displayName?: string | null;
      country?: string | null;
      locale?: string;
    },
  ) {
    if (!hasCredential.value) return null;
    return $fetch<Record<string, unknown>>(
      `/api/v1/admin/accounts/${encodeURIComponent(accountId)}`,
      {
        method: "POST",
        body: payload,
        headers: authHeaders(),
      },
    );
  }

  async function deleteAccount(accountId: string) {
    if (!hasCredential.value) return null;
    return $fetch<Record<string, unknown>>(
      `/api/v1/admin/accounts/${encodeURIComponent(accountId)}/delete`,
      {
        method: "POST",
        headers: authHeaders(),
      },
    );
  }

  async function createPlanGrant(
    accountId: string,
    payload: {
      productId: string;
      planVersionId: string;
      source?: string;
      endsAt?: string | null;
      reason?: string | null;
    },
  ) {
    if (!hasCredential.value) return null;
    return $fetch<Record<string, unknown>>(
      `/api/v1/admin/accounts/${encodeURIComponent(accountId)}/plan-grants`,
      {
        method: "POST",
        body: payload,
        headers: authHeaders(),
      },
    );
  }

  async function revokePlanGrant(accountId: string, grantId: string) {
    if (!hasCredential.value) return null;
    return $fetch<Record<string, unknown>>(
      `/api/v1/admin/accounts/${encodeURIComponent(accountId)}/plan-grants/${encodeURIComponent(grantId)}/revoke`,
      {
        method: "POST",
        headers: authHeaders(),
      },
    );
  }

  async function createEntitlementOverride(
    accountId: string,
    payload: {
      productId: string;
      key: string;
      value: boolean | number | string;
      reason: string;
      expiresAt?: string | null;
    },
  ) {
    if (!hasCredential.value) return null;
    return $fetch<Record<string, unknown>>(
      `/api/v1/admin/accounts/${encodeURIComponent(accountId)}/entitlement-overrides`,
      {
        method: "POST",
        body: payload,
        headers: authHeaders(),
      },
    );
  }

  async function revokeEntitlementOverride(
    accountId: string,
    overrideId: string,
  ) {
    if (!hasCredential.value) return null;
    return $fetch<Record<string, unknown>>(
      `/api/v1/admin/accounts/${encodeURIComponent(accountId)}/entitlement-overrides/${encodeURIComponent(overrideId)}/revoke`,
      {
        method: "POST",
        headers: authHeaders(),
      },
    );
  }

  async function createLimitOverride(
    accountId: string,
    payload: {
      productId: string;
      rule: {
        scope: "account" | "actor";
        window: "minute" | "hour" | "day" | "month";
        meter: "credits" | "requests" | "cost_nanos";
        max: string;
        feature?: string;
      };
      reason: string;
      expiresAt?: string | null;
    },
  ) {
    if (!hasCredential.value) return null;
    return $fetch<Record<string, unknown>>(
      `/api/v1/admin/accounts/${encodeURIComponent(accountId)}/limit-overrides`,
      {
        method: "POST",
        body: payload,
        headers: authHeaders(),
      },
    );
  }

  async function revokeLimitOverride(accountId: string, overrideId: string) {
    if (!hasCredential.value) return null;
    return $fetch<Record<string, unknown>>(
      `/api/v1/admin/accounts/${encodeURIComponent(accountId)}/limit-overrides/${encodeURIComponent(overrideId)}/revoke`,
      {
        method: "POST",
        headers: authHeaders(),
      },
    );
  }

  async function fetchAudit() {
    if (!hasCredential.value) return [];
    return $fetch<Array<Record<string, unknown>>>("/api/v1/admin/audit", {
      headers: authHeaders(),
    });
  }

  async function fetchStaff(q?: string) {
    if (!hasCredential.value) return [];
    const query = q?.trim() ? `?q=${encodeURIComponent(q.trim())}` : "";
    return $fetch<Array<Record<string, unknown>>>(
      `/api/v1/admin/staff${query}`,
      {
        headers: authHeaders(),
      },
    );
  }

  async function fetchStaffDetail(staffId: string) {
    if (!hasCredential.value) return null;
    return $fetch<Record<string, unknown>>(
      `/api/v1/admin/staff/${encodeURIComponent(staffId)}`,
      {
        headers: authHeaders(),
      },
    );
  }

  async function updateStaff(
    staffId: string,
    payload: { displayName?: string | null; roles?: string[] },
  ) {
    if (!hasCredential.value) return null;
    return $fetch<Record<string, unknown>>(
      `/api/v1/admin/staff/${encodeURIComponent(staffId)}`,
      {
        method: "POST",
        body: payload,
        headers: authHeaders(),
      },
    );
  }

  async function fetchUsage() {
    if (!hasCredential.value) return [];
    return $fetch<Array<Record<string, unknown>>>("/api/v1/admin/usage", {
      headers: authHeaders(),
    });
  }

  async function rotateWebhookSecret(endpointId: string) {
    if (!hasCredential.value) return null;
    busy.value = true;
    error.value = "";
    secret.value = "";
    try {
      const result = await $fetch<{
        id: string;
        secret: string;
        keyHint: string;
        keyVersion: number;
        previousSecretExpiresAt: string;
      }>(
        `/api/v1/admin/webhooks/${encodeURIComponent(endpointId)}/rotate-secret`,
        {
          method: "POST",
          headers: authHeaders(),
        },
      );
      secret.value = result.secret;
      await load();
      return result;
    } catch (e) {
      error.value = errorMessageKey(e);
      return null;
    } finally {
      busy.value = false;
    }
  }

  async function sendTestWebhook(endpointId: string) {
    if (!hasCredential.value) return null;
    busy.value = true;
    error.value = "";
    try {
      return await $fetch<{
        eventId: string;
        deliveryId: string;
        status: string;
        lastError: string | null;
      }>(`/api/v1/admin/webhooks/${encodeURIComponent(endpointId)}/test`, {
        method: "POST",
        headers: authHeaders(),
      });
    } catch (e) {
      error.value = errorMessageKey(e);
      return null;
    } finally {
      busy.value = false;
    }
  }

  async function fetchWebhookDeliveries(filters?: {
    productId?: string;
    endpointId?: string;
    status?: string;
  }) {
    if (!hasCredential.value) return [];
    const params = new URLSearchParams();
    if (filters?.productId) params.set("productId", filters.productId);
    if (filters?.endpointId) params.set("endpointId", filters.endpointId);
    if (filters?.status) params.set("status", filters.status);
    const query = params.size > 0 ? `?${params}` : "";
    return $fetch<Array<Record<string, unknown>>>(
      `/api/v1/admin/webhooks/deliveries${query}`,
      {
        headers: authHeaders(),
      },
    );
  }

  async function retryWebhookDelivery(deliveryId: string) {
    if (!hasCredential.value) return false;
    busy.value = true;
    error.value = "";
    try {
      await $fetch(
        `/api/v1/admin/webhooks/deliveries/${encodeURIComponent(deliveryId)}/retry`,
        {
          method: "POST",
          headers: authHeaders(),
        },
      );
      return true;
    } catch (e) {
      error.value = errorMessageKey(e);
      return false;
    } finally {
      busy.value = false;
    }
  }

  async function resolve(): Promise<void> {
    if (resolved.value) return;
    const session = await fetchSessionStatus();
    if (session) {
      oidcEnabled.value = session.oidcEnabled;
      devEnabled.value =
        session.devEnabled || config.public.devLoginEnabled === true;
    }
    if (session?.authenticated) {
      authMode.value = "oidc";
      token.value = "";
      tokenInput.value = "";
      await load();
      return;
    }
    const stored = readStoredToken();
    if (stored) {
      token.value = stored;
      tokenInput.value = stored;
      authMode.value = stored === "dev-admin" ? "dev" : "token";
      await load();
    } else {
      resolved.value = true;
    }
  }

  return {
    token,
    tokenInput,
    authMode,
    busy,
    error,
    secret,
    catalog,
    staffMe,
    can,
    hasRole,
    resolved,
    oidcEnabled,
    devEnabled,
    isAuthenticated,
    authHeaders,
    load,
    signInSso,
    signInWithToken,
    signInDev,
    disconnect,
    signOut: disconnect,
    executeAction,
    updateEntity,
    deleteEntity,
    fetchAccounts,
    createAccount,
    fetchAccountDetail,
    updateAccount,
    deleteAccount,
    createPlanGrant,
    revokePlanGrant,
    createEntitlementOverride,
    revokeEntitlementOverride,
    createLimitOverride,
    revokeLimitOverride,
    fetchStaff,
    fetchStaffDetail,
    updateStaff,
    fetchAudit,
    fetchUsage,
    rotateWebhookSecret,
    sendTestWebhook,
    fetchWebhookDeliveries,
    retryWebhookDelivery,
    resolve,
  };
});
