import { BillingHttpError } from "@billing/client";
import {
  byokAuthorizeResponseSchema,
  byokUsageResponseSchema,
  entitlementsSchema,
  gatewayCatalogSchema,
  holdSchema,
  resolvedAccountCredentialSchema,
  resolvedProductCredentialsSchema,
} from "@billing/contracts";
import { z } from "zod";

const resolvedIdentitySchema = z.object({
  identityId: z.uuid(),
  accountId: z.uuid(),
  status: z.enum(["active", "suspended", "deleted"]),
  emailVerified: z.boolean(),
});

const resolvedPatSchema = z.object({
  keyId: z.string().min(1),
  accountId: z.uuid(),
  identityId: z.uuid(),
  status: z.enum(["active", "suspended", "deleted"]),
  productId: z.uuid().optional(),
  productCode: z.string().min(1).optional(),
  allowedProductCodes: z.array(z.string().min(1)).optional(),
  scopes: z.array(z.string()),
});

const resolvedProductApiKeySchema = z.object({
  productId: z.uuid(),
  productCode: z.string().min(1),
  scopes: z.array(z.string()),
});

const productByCodeSchema = z.object({
  productId: z.uuid(),
  code: z.string().min(1),
  name: z.string(),
  status: z.string(),
});

export type ResolvedIdentity = z.infer<typeof resolvedIdentitySchema>;
export type ResolvedPat = z.infer<typeof resolvedPatSchema>;
export type ResolvedProductApiKey = z.infer<typeof resolvedProductApiKeySchema>;
export type ProductByCode = z.infer<typeof productByCodeSchema>;

export class InternalBillingClient {
  private readonly getKeys: () => string[];

  constructor(
    private readonly baseUrl: string,
    serviceKeys: string[] | (() => string[]),
  ) {
    this.getKeys =
      typeof serviceKeys === "function" ? serviceKeys : () => serviceKeys;
  }

  private async request(
    path: string,
    body?: unknown,
    idempotencyKey?: string,
  ): Promise<unknown> {
    const keys = this.getKeys();
    if (keys.length === 0) {
      throw new BillingHttpError(503, "INTERNAL_AUTH_NOT_CONFIGURED");
    }

    let lastError: BillingHttpError | undefined;
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i]!;
      const response = await fetch(new URL(path, this.baseUrl), {
        method: body === undefined ? "GET" : "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          ...(idempotencyKey === undefined
            ? {}
            : { "Idempotency-Key": idempotencyKey }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(5000),
      });

      if (response.ok) {
        return response.json();
      }

      let code: string | undefined;
      try {
        const parsed = (await response.json()) as { code?: unknown };
        if (typeof parsed?.code === "string") code = parsed.code;
      } catch {
        // Ignore non-JSON error body
      }

      lastError = new BillingHttpError(response.status, code);
      if (
        response.status === 401 &&
        code === "INTERNAL_AUTH_REQUIRED" &&
        i < keys.length - 1
      ) {
        continue;
      }
      throw lastError;
    }

    throw (
      lastError ?? new BillingHttpError(503, "INTERNAL_AUTH_NOT_CONFIGURED")
    );
  }

  async resolveIdentity(input: {
    issuer: string;
    subject: string;
    email?: string;
    emailVerified?: boolean;
    displayName?: string;
    accessToken?: string;
    productId?: string;
    productCode?: string;
  }): Promise<ResolvedIdentity> {
    return resolvedIdentitySchema.parse(
      await this.request("/api/v1/internal/identities/resolve", input),
    );
  }

  async resolvePat(
    apiKey: string,
    requiredScopes?: string[],
  ): Promise<ResolvedPat> {
    return resolvedPatSchema.parse(
      await this.request("/api/v1/internal/pat/resolve", {
        apiKey,
        ...(requiredScopes ? { requiredScopes } : {}),
      }),
    );
  }

  async resolveProductApiKey(
    apiKey: string,
    requiredScopes?: string[],
  ): Promise<ResolvedProductApiKey> {
    return resolvedProductApiKeySchema.parse(
      await this.request("/api/v1/internal/products/resolve-api-key", {
        apiKey,
        ...(requiredScopes ? { requiredScopes } : {}),
      }),
    );
  }

  async productByCode(code: string): Promise<ProductByCode> {
    return productByCodeSchema.parse(
      await this.request(
        `/api/v1/internal/products/by-code/${encodeURIComponent(code)}`,
      ),
    );
  }

  async catalogModels(productId: string) {
    return gatewayCatalogSchema.parse(
      await this.request(
        `/api/v1/internal/products/${encodeURIComponent(productId)}/catalog/models`,
      ),
    );
  }

  async entitlements(productId: string, accountId: string) {
    return entitlementsSchema.parse(
      await this.request(
        `/api/v1/internal/products/${encodeURIComponent(productId)}/entitlements/${encodeURIComponent(accountId)}`,
      ),
    );
  }

  async productCredentials(productId: string) {
    return resolvedProductCredentialsSchema.parse(
      await this.request(
        `/api/v1/internal/products/${encodeURIComponent(productId)}/credentials`,
      ),
    );
  }

  async accountCredential(
    productId: string,
    accountId: string,
    provider: string,
  ) {
    return resolvedAccountCredentialSchema.parse(
      await this.request(
        `/api/v1/internal/products/${encodeURIComponent(productId)}/credentials/accounts/${encodeURIComponent(accountId)}/${encodeURIComponent(provider)}`,
      ),
    );
  }

  async reserveMetered(
    productId: string,
    input: {
      accountId: string;
      featureId: string;
      modelId?: string;
      actorId?: string;
      meters: Record<string, string>;
    },
    idempotencyKey: string,
  ) {
    const result = (await this.request(
      `/api/v1/internal/products/${encodeURIComponent(productId)}/metering/reserve`,
      input,
      idempotencyKey,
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
    productId: string,
    holdId: string,
    usage: {
      meters: Record<string, string>;
      providerCostNanos?: string;
      rawUsage?: Record<string, unknown>;
      status?: "ok" | "partial" | "error";
    },
  ) {
    return holdSchema.parse(
      await this.request(
        `/api/v1/internal/products/${encodeURIComponent(productId)}/metering/${encodeURIComponent(holdId)}/commit`,
        usage,
      ),
    );
  }

  async reportDiscrepancy(productId: string, holdId: string, reason: string) {
    return this.request(
      `/api/v1/internal/products/${encodeURIComponent(productId)}/metering/${encodeURIComponent(holdId)}/discrepancy`,
      { reason },
    );
  }

  async authorizeByok(
    productId: string,
    input: {
      accountId: string;
      featureId: string;
      modelId?: string;
      actorId?: string;
    },
  ) {
    return byokAuthorizeResponseSchema.parse(
      await this.request(
        `/api/v1/internal/products/${encodeURIComponent(productId)}/metering/byok-authorize`,
        input,
      ),
    );
  }

  async recordByokUsage(
    productId: string,
    input: {
      accountId: string;
      featureId: string;
      modelId?: string;
      actorId?: string;
      meters: Record<string, string>;
      rawUsage?: Record<string, unknown>;
      status?: "ok" | "partial" | "error";
    },
    idempotencyKey: string,
  ) {
    return byokUsageResponseSchema.parse(
      await this.request(
        `/api/v1/internal/products/${encodeURIComponent(productId)}/metering/byok-usage`,
        input,
        idempotencyKey,
      ),
    );
  }

  async extendHold(
    productId: string,
    holdId: string,
    extendSec?: number,
    meters?: Record<string, string>,
  ) {
    return holdSchema.parse(
      await this.request(
        `/api/v1/internal/products/${encodeURIComponent(productId)}/holds/${encodeURIComponent(holdId)}/extend`,
        {
          ...(extendSec === undefined ? {} : { extendSec }),
          ...(meters === undefined ? {} : { meters }),
        },
      ),
    );
  }

  async releaseHold(productId: string, holdId: string) {
    return holdSchema.parse(
      await this.request(
        `/api/v1/internal/products/${encodeURIComponent(productId)}/holds/${encodeURIComponent(holdId)}/release`,
        {},
      ),
    );
  }
}
