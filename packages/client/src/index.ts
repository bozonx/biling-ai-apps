import type { PricingDimensions, UsageItem } from "@billing/contracts";
import {
  walletSchema,
  operationsSchema,
  operationSchema,
  healthSchema,
  holdSchema,
  limitStatusSchema,
  entitlementsSchema,
  usageSchema,
  gatewayCatalogSchema,
  catalogPlansSchema,
  catalogCreditPacksSchema,
  s2sSubscriptionsSchema,
  externalAccountResponseSchema,
  resolvedProductCredentialsSchema,
  resolvedAccountCredentialSchema,
  accountProviderCredentialSummarySchema,
  accountProviderCredentialSummariesSchema,
  byokAuthorizeResponseSchema,
  byokUsageResponseSchema,
  providerCredentialTestResultSchema,
} from "@billing/contracts";
export class BillingHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code?: string,
    readonly limitId?: string,
    readonly resetsAt?: string | null,
  ) {
    super(`Billing HTTP ${status}`);
    this.name = "BillingHttpError";
  }
}

export class BillingClient {
  constructor(private readonly baseUrl: string) {}
  private async read(
    path: string,
    apiKey: string,
    body?: unknown,
    key?: string,
  ) {
    const response = await fetch(new URL(path, this.baseUrl), {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(key === undefined ? {} : { "Idempotency-Key": key }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      let code: string | undefined;
      let limitId: string | undefined;
      let resetsAt: string | null | undefined;
      try {
        const parsed = (await response.json()) as {
          code?: unknown;
          limitId?: unknown;
          resetsAt?: unknown;
        };
        if (typeof parsed?.code === "string") code = parsed.code;
        if (typeof parsed?.limitId === "string") limitId = parsed.limitId;
        if (typeof parsed?.resetsAt === "string" || parsed?.resetsAt === null)
          resetsAt = parsed.resetsAt;
      } catch {
        // Ignore non-JSON error body
      }
      throw new BillingHttpError(response.status, code, limitId, resetsAt);
    }
    return response.json();
  }
  async wallet(accountId: string, apiKey: string) {
    return walletSchema.parse(
      await this.read(
        `/api/v1/s2s/wallets/${encodeURIComponent(accountId)}`,
        apiKey,
      ),
    );
  }
  async limits(
    accountId: string,
    apiKey: string,
    filters: { actorId?: string; featureId?: string } = {},
  ) {
    const query = new URLSearchParams();
    if (filters.actorId) query.set("actorId", filters.actorId);
    if (filters.featureId) query.set("featureId", filters.featureId);
    return limitStatusSchema.parse(
      await this.read(
        `/api/v1/s2s/limits/${encodeURIComponent(accountId)}?${query}`,
        apiKey,
      ),
    );
  }
  async operations(accountId: string, apiKey: string, before?: string) {
    const query = before ? `?${new URLSearchParams({ before })}` : "";
    return operationsSchema.parse(
      await this.read(
        `/api/v1/s2s/wallets/${encodeURIComponent(accountId)}/operations${query}`,
        apiKey,
      ),
    );
  }
  async reserve(
    input: {
      accountId: string;
      featureId: string;
      amountMilli: string;
      actorId?: string;
      estimatedCostNanos?: string;
      allowPurchasedCredits?: boolean;
    },
    apiKey: string,
    idempotencyKey: string,
  ) {
    return holdSchema.parse(
      await this.read("/api/v1/s2s/holds", apiKey, input, idempotencyKey),
    );
  }
  async reportDiscrepancy(holdId: string, apiKey: string, reason: string) {
    return this.read(
      `/api/v1/s2s/metering/${encodeURIComponent(holdId)}/discrepancy`,
      apiKey,
      { reason },
    );
  }
  async reserveMetered(
    input: {
      accountId: string;
      featureId: string;
      modelId?: string;
      meters: Record<string, string>;
      dimensions?: PricingDimensions;
      items?: UsageItem[];
      actorId?: string;
      allowPurchasedCredits?: boolean;
    },
    apiKey: string,
    key: string,
  ) {
    const result = (await this.read(
      "/api/v1/s2s/metering/reserve",
      apiKey,
      input,
      key,
    )) as {
      hold: unknown;
      model: {
        id: string;
        provider: string;
        model: string;
        variant: string;
        kind: string;
      };
    };
    return { hold: holdSchema.parse(result.hold), model: result.model };
  }
  async commitMetered(
    holdId: string,
    apiKey: string,
    usage: {
      meters: Record<string, string>;
      dimensions?: PricingDimensions;
      items?: UsageItem[];
      providerCostNanos?: string;
      rawUsage?: Record<string, unknown>;
      status?: "ok" | "partial" | "error";
    },
  ) {
    return holdSchema.parse(
      await this.read(
        `/api/v1/s2s/metering/${encodeURIComponent(holdId)}/commit`,
        apiKey,
        usage,
      ),
    );
  }
  async commit(
    holdId: string,
    apiKey: string,
    actual?: { creditsMilli: string; costNanos: string },
  ) {
    return holdSchema.parse(
      await this.read(
        `/api/v1/s2s/holds/${encodeURIComponent(holdId)}/commit`,
        apiKey,
        actual ?? {},
      ),
    );
  }
  async release(holdId: string, apiKey: string) {
    return holdSchema.parse(
      await this.read(
        `/api/v1/s2s/holds/${encodeURIComponent(holdId)}/release`,
        apiKey,
        {},
      ),
    );
  }
  async extendHold(
    holdId: string,
    apiKey: string,
    extendSec?: number,
    meters?: Record<string, string>,
  ) {
    return holdSchema.parse(
      await this.read(
        `/api/v1/s2s/holds/${encodeURIComponent(holdId)}/extend`,
        apiKey,
        {
          ...(extendSec === undefined ? {} : { extendSec }),
          ...(meters === undefined ? {} : { meters }),
        },
      ),
    );
  }
  async grant(
    input: {
      accountId: string;
      amountMilli: string;
      creditRateVersionId: string;
      kind?: "compensation" | "promo";
      reason?: string | null;
      expiresAt?: string | null;
    },
    apiKey: string,
    idempotencyKey: string,
  ) {
    return operationSchema.parse(
      await this.read(
        "/api/v1/s2s/credits/grant",
        apiKey,
        input,
        idempotencyKey,
      ),
    );
  }
  async catalogModels(apiKey: string) {
    return gatewayCatalogSchema.parse(
      await this.read("/api/v1/s2s/catalog/models", apiKey),
    );
  }
  async catalogPlans(
    apiKey: string,
    filters?: { source?: string; region?: string; currency?: string },
  ) {
    const params = new URLSearchParams();
    if (filters?.source) params.set("source", filters.source);
    if (filters?.region) params.set("region", filters.region);
    if (filters?.currency) params.set("currency", filters.currency);
    const query = params.size > 0 ? `?${params}` : "";
    return catalogPlansSchema.parse(
      await this.read(`/api/v1/s2s/catalog/plans${query}`, apiKey),
    );
  }
  async catalogCreditPacks(
    apiKey: string,
    filters?: { source?: string; region?: string; currency?: string },
  ) {
    const params = new URLSearchParams();
    if (filters?.source) params.set("source", filters.source);
    if (filters?.region) params.set("region", filters.region);
    if (filters?.currency) params.set("currency", filters.currency);
    const query = params.size > 0 ? `?${params}` : "";
    return catalogCreditPacksSchema.parse(
      await this.read(`/api/v1/s2s/catalog/credit-packs${query}`, apiKey),
    );
  }
  async entitlements(accountId: string, apiKey: string) {
    return entitlementsSchema.parse(
      await this.read(
        `/api/v1/s2s/entitlements/${encodeURIComponent(accountId)}`,
        apiKey,
      ),
    );
  }
  async subscriptions(accountId: string, apiKey: string) {
    return s2sSubscriptionsSchema.parse(
      await this.read(
        `/api/v1/s2s/subscriptions/${encodeURIComponent(accountId)}`,
        apiKey,
      ),
    );
  }
  async usage(accountId: string, apiKey: string, before?: string) {
    const query = before ? `?${new URLSearchParams({ before })}` : "";
    return usageSchema.parse(
      await this.read(
        `/api/v1/s2s/usage/${encodeURIComponent(accountId)}${query}`,
        apiKey,
      ),
    );
  }
  async findExternalAccount(subject: string, apiKey: string) {
    return externalAccountResponseSchema.parse(
      await this.read(
        `/api/v1/s2s/accounts/external/${encodeURIComponent(subject)}`,
        apiKey,
      ),
    );
  }
  async ensureExternalAccount(
    input: {
      subject: string;
      email?: string;
      displayName?: string;
      country?: string;
      locale?: string;
    },
    apiKey: string,
  ) {
    return externalAccountResponseSchema.parse(
      await this.read("/api/v1/s2s/accounts/external", apiKey, input),
    );
  }
  async health() {
    const response = await fetch(new URL("/health", this.baseUrl), {
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error(`Billing HTTP ${response.status}`);
    return healthSchema.parse(await response.json());
  }
  async productCredentials(apiKey: string) {
    return resolvedProductCredentialsSchema.parse(
      await this.read("/api/v1/s2s/credentials/product", apiKey),
    );
  }
  async accountCredential(accountId: string, provider: string, apiKey: string) {
    return resolvedAccountCredentialSchema.parse(
      await this.read(
        `/api/v1/s2s/credentials/accounts/${encodeURIComponent(accountId)}/${encodeURIComponent(provider)}`,
        apiKey,
      ),
    );
  }
  async authorizeByok(
    input: {
      accountId: string;
      featureId: string;
      modelId?: string;
      actorId?: string;
    },
    apiKey: string,
  ) {
    return byokAuthorizeResponseSchema.parse(
      await this.read("/api/v1/s2s/metering/byok-authorize", apiKey, input),
    );
  }
  async recordByokUsage(
    input: {
      accountId: string;
      featureId: string;
      modelId?: string;
      actorId?: string;
      meters: Record<string, string>;
      dimensions?: PricingDimensions;
      items?: UsageItem[];
      rawUsage?: Record<string, unknown>;
      status?: "ok" | "partial" | "error";
    },
    apiKey: string,
    idempotencyKey: string,
  ) {
    return byokUsageResponseSchema.parse(
      await this.read(
        "/api/v1/s2s/metering/byok-usage",
        apiKey,
        input,
        idempotencyKey,
      ),
    );
  }
  async testAccountByokCredential(
    accountId: string,
    provider: string,
    apiKey: string,
  ) {
    return providerCredentialTestResultSchema.parse(
      await this.read(
        `/api/v1/s2s/byok/${encodeURIComponent(accountId)}/${encodeURIComponent(provider)}/test`,
        apiKey,
        {},
      ),
    );
  }
  async listAccountByokCredentials(accountId: string, apiKey: string) {
    return accountProviderCredentialSummariesSchema.parse(
      await this.read(
        `/api/v1/s2s/byok/${encodeURIComponent(accountId)}`,
        apiKey,
      ),
    );
  }
  async upsertAccountByokCredential(
    accountId: string,
    input: {
      provider: string;
      apiKey: string;
      config?: Record<string, unknown> | null;
      status?: "active" | "disabled";
      validate?: boolean;
    },
    apiKey: string,
  ) {
    return accountProviderCredentialSummarySchema.parse(
      await this.read(
        `/api/v1/s2s/byok/${encodeURIComponent(accountId)}`,
        apiKey,
        input,
      ),
    );
  }
  async deleteAccountByokCredential(
    accountId: string,
    provider: string,
    apiKey: string,
  ) {
    return this.read(
      `/api/v1/s2s/byok/${encodeURIComponent(accountId)}/${encodeURIComponent(provider)}/delete`,
      apiKey,
      {},
    );
  }
}

export {
  WebhookVerificationError,
  signWebhookPayload,
  verifyWebhookSignature,
  type WebhookVerificationErrorCode,
} from "./webhooks.js";
