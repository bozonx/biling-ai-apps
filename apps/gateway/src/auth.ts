import { ForbiddenException, UnauthorizedException } from "@nestjs/common";
import { createHash } from "node:crypto";
import { Redis } from "ioredis";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { BillingHttpError } from "@billing/client";
import {
  API_KEYS_INVALIDATION_CHANNEL,
  classifyGatewayToken,
} from "@billing/contracts";
import { parseOidcProductClients } from "./config.js";
import type {
  InternalBillingClient,
  ProductByCode,
  ResolvedIdentity,
  ResolvedPat,
  ResolvedProductApiKey,
} from "./internal-client.js";

export { API_KEYS_INVALIDATION_CHANNEL };
const DEFAULT_CACHE_TTL_MS = 45_000;

export type ApiKeyInvalidationMessage =
  | { scope: "product_api_key"; keyHash?: string; productId?: string }
  | { scope: "pat"; keyId?: string; keyHash?: string; accountId?: string };

export interface GatewayAuthContext {
  mode: "user_jwt" | "pat" | "s2s" | "ws_ticket";
  productId: string;
  productCode: string;
  accountId?: string;
  actorId?: string;
  principalKey: string;
}

interface UserOidcConfig {
  issuer: string;
  audience: string;
  jwksUrl: string;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function extractOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : undefined;
}

function extractOptionalBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function readUserOidcConfig(): UserOidcConfig | null {
  const issuer = process.env.USER_OIDC_ISSUER?.trim();
  const audience = process.env.USER_OIDC_AUDIENCE?.trim();
  const jwksUrl = process.env.USER_OIDC_JWKS_URL?.trim();
  if (!issuer || !audience || !jwksUrl) return null;
  return { issuer, audience, jwksUrl };
}

function mapBillingAuthError(error: unknown): never {
  if (error instanceof BillingHttpError) {
    if (error.status === 401) {
      throw new UnauthorizedException({
        code: error.code ?? "INVALID_API_KEY",
      });
    }
    if (error.status === 403) {
      throw new ForbiddenException({
        code: error.code ?? "FORBIDDEN",
      });
    }
    if (error.status === 404) {
      throw new ForbiddenException({
        code: error.code ?? "PRODUCT_NOT_ACTIVE",
      });
    }
  }
  throw error;
}

export class GatewayAuthService {
  private subscriber?: Redis;
  private readonly jwksCache = new Map<
    string,
    ReturnType<typeof createRemoteJWKSet>
  >();
  private readonly productByCodeCache = new Map<
    string,
    { data: ProductByCode; expiresAt: number }
  >();
  private readonly identityCache = new Map<
    string,
    { data: ResolvedIdentity; expiresAt: number }
  >();
  private readonly patCache = new Map<
    string,
    { data: ResolvedPat; expiresAt: number }
  >();
  private readonly s2sKeyCache = new Map<
    string,
    { data: ResolvedProductApiKey; expiresAt: number }
  >();

  constructor(
    private readonly internalBilling: Pick<
      InternalBillingClient,
      | "resolveIdentity"
      | "resolvePat"
      | "resolveProductApiKey"
      | "productByCode"
    >,
    private readonly redisConfig?: { host: string; port: number },
    private readonly ttlMs: number = DEFAULT_CACHE_TTL_MS,
  ) {}

  async start(): Promise<void> {
    if (!this.redisConfig || this.subscriber) return;
    let sub: Redis | undefined;
    try {
      sub = new Redis({
        host: this.redisConfig.host,
        port: this.redisConfig.port,
        lazyConnect: true,
        maxRetriesPerRequest: 1,
      });
      sub.on("error", () => undefined);
      sub.on("message", (_channel, message) => {
        this.handleInvalidationMessage(message);
      });
      await sub.connect();
      await sub.subscribe(API_KEYS_INVALIDATION_CHANNEL);
      this.subscriber = sub;
    } catch {
      sub?.disconnect();
    }
  }

  async close(): Promise<void> {
    if (!this.subscriber) return;
    const sub = this.subscriber;
    this.subscriber = undefined;
    try {
      await sub.unsubscribe(API_KEYS_INVALIDATION_CHANNEL);
      await sub.quit();
    } catch {
      sub.disconnect();
    }
  }

  handleInvalidationMessage(raw: string): void {
    try {
      const parsed = JSON.parse(raw) as ApiKeyInvalidationMessage;
      this.invalidate(parsed);
    } catch {
      // Ignore malformed pub/sub payloads.
    }
  }

  invalidate(message: ApiKeyInvalidationMessage): void {
    if (message.scope === "product_api_key") {
      if (message.keyHash) {
        this.s2sKeyCache.delete(message.keyHash);
      }
      if (message.productId) {
        for (const [hash, entry] of this.s2sKeyCache.entries()) {
          if (entry.data.productId === message.productId) {
            this.s2sKeyCache.delete(hash);
          }
        }
      }
      return;
    }
    if (message.scope === "pat") {
      if (message.keyHash) {
        this.patCache.delete(message.keyHash);
      }
      if (message.keyId) {
        for (const [hash, entry] of this.patCache.entries()) {
          if (entry.data.keyId === message.keyId) {
            this.patCache.delete(hash);
          }
        }
      }
      if (message.accountId) {
        for (const [hash, entry] of this.patCache.entries()) {
          if (entry.data.accountId === message.accountId) {
            this.patCache.delete(hash);
          }
        }
      }
    }
  }

  private getJwks(jwksUrl: string): ReturnType<typeof createRemoteJWKSet> {
    let jwks = this.jwksCache.get(jwksUrl);
    if (!jwks) {
      jwks = createRemoteJWKSet(new URL(jwksUrl));
      this.jwksCache.set(jwksUrl, jwks);
    }
    return jwks;
  }

  private async getActiveProductByCode(code: string): Promise<ProductByCode> {
    const now = Date.now();
    const cached = this.productByCodeCache.get(code);
    if (cached && cached.expiresAt > now) {
      if (cached.data.status !== "active") {
        throw new ForbiddenException({ code: "PRODUCT_NOT_ACTIVE" });
      }
      return cached.data;
    }
    const product = await this.internalBilling
      .productByCode(code)
      .catch(mapBillingAuthError);
    this.productByCodeCache.set(code, {
      data: product,
      expiresAt: now + this.ttlMs,
    });
    if (product.status !== "active") {
      throw new ForbiddenException({ code: "PRODUCT_NOT_ACTIVE" });
    }
    return product;
  }

  async authenticate(
    token: string,
    options?: { productCodeHeader?: string },
  ): Promise<GatewayAuthContext> {
    const trimmed = token.trim();
    const kind = classifyGatewayToken(trimmed);
    if (kind === "invalid") {
      throw new UnauthorizedException({ code: "INVALID_API_KEY" });
    }

    if (kind === "jwt") {
      return this.authenticateJwt(trimmed);
    }
    if (kind === "pat") {
      return this.authenticatePat(trimmed, options?.productCodeHeader);
    }
    return this.authenticateS2sKey(trimmed);
  }

  private async authenticateJwt(token: string): Promise<GatewayAuthContext> {
    const oidcConfig = readUserOidcConfig();
    if (!oidcConfig) {
      throw new UnauthorizedException({ code: "INVALID_TOKEN" });
    }

    let payload: Record<string, unknown>;
    try {
      const verified = await jwtVerify(
        token,
        this.getJwks(oidcConfig.jwksUrl),
        {
          issuer: oidcConfig.issuer,
          audience: oidcConfig.audience,
          algorithms: ["RS256", "ES256"],
          requiredClaims: ["sub", "exp"],
        },
      );
      payload = verified.payload as Record<string, unknown>;
    } catch {
      throw new UnauthorizedException({ code: "INVALID_TOKEN" });
    }

    const subject = extractOptionalString(payload.sub);
    if (!subject) {
      throw new UnauthorizedException({ code: "INVALID_TOKEN" });
    }

    const clientId =
      extractOptionalString(payload.azp) ??
      extractOptionalString(payload.client_id);
    if (!clientId) {
      throw new ForbiddenException({ code: "UNKNOWN_OIDC_CLIENT" });
    }
    const productCode = parseOidcProductClients().get(clientId);
    if (!productCode) {
      throw new ForbiddenException({ code: "UNKNOWN_OIDC_CLIENT" });
    }

    const product = await this.getActiveProductByCode(productCode);
    const cacheKey = `${oidcConfig.issuer}:${subject}:${product.productId}`;
    const now = Date.now();
    let identity = this.identityCache.get(cacheKey)?.data;
    const cachedEntry = this.identityCache.get(cacheKey);
    if (!cachedEntry || cachedEntry.expiresAt <= now) {
      identity = await this.internalBilling
        .resolveIdentity({
          issuer: oidcConfig.issuer,
          subject,
          ...(extractOptionalString(payload.email)
            ? { email: extractOptionalString(payload.email) }
            : {}),
          ...(extractOptionalBoolean(payload.email_verified) !== undefined
            ? { emailVerified: extractOptionalBoolean(payload.email_verified) }
            : {}),
          ...(extractOptionalString(payload.name)
            ? { displayName: extractOptionalString(payload.name) }
            : {}),
          accessToken: token,
          productId: product.productId,
        })
        .catch(mapBillingAuthError);
      this.identityCache.set(cacheKey, {
        data: identity,
        expiresAt: now + this.ttlMs,
      });
    }

    if (!identity || identity.status !== "active") {
      throw new ForbiddenException({ code: "ACCOUNT_SUSPENDED" });
    }
    if (!identity.emailVerified) {
      this.identityCache.delete(cacheKey);
      throw new ForbiddenException({ code: "EMAIL_NOT_VERIFIED" });
    }

    return {
      mode: "user_jwt",
      productId: product.productId,
      productCode: product.code,
      accountId: identity.accountId,
      actorId: identity.identityId,
      principalKey: `jwt:${identity.identityId}`,
    };
  }

  private async authenticatePat(
    token: string,
    productCodeHeader?: string,
  ): Promise<GatewayAuthContext> {
    const keyHash = sha256Hex(token);
    const now = Date.now();
    const cached = this.patCache.get(keyHash);
    let pat: ResolvedPat;
    if (cached && cached.expiresAt > now) {
      pat = cached.data;
    } else {
      pat = await this.internalBilling
        .resolvePat(token, ["ai:invoke"])
        .catch(mapBillingAuthError);
      this.patCache.set(keyHash, {
        data: pat,
        expiresAt: now + this.ttlMs,
      });
    }

    if (pat.status !== "active") {
      throw new ForbiddenException({ code: "ACCOUNT_SUSPENDED" });
    }
    if (!pat.scopes.includes("ai:invoke")) {
      throw new ForbiddenException({ code: "INSUFFICIENT_SCOPE" });
    }

    let productId: string;
    let productCode: string;
    if (pat.productId && pat.productCode) {
      productId = pat.productId;
      productCode = pat.productCode;
    } else {
      const requestedCode = productCodeHeader?.trim();
      if (
        !requestedCode ||
        !pat.allowedProductCodes ||
        !pat.allowedProductCodes.includes(requestedCode)
      ) {
        throw new ForbiddenException({ code: "PRODUCT_NOT_ALLOWED" });
      }
      const product = await this.getActiveProductByCode(requestedCode);
      productId = product.productId;
      productCode = product.code;
    }

    return {
      mode: "pat",
      productId,
      productCode,
      accountId: pat.accountId,
      actorId: pat.identityId,
      principalKey: `pat:${pat.keyId}`,
    };
  }

  private async authenticateS2sKey(token: string): Promise<GatewayAuthContext> {
    const keyHash = sha256Hex(token);
    const now = Date.now();
    const cached = this.s2sKeyCache.get(keyHash);
    let resolved: ResolvedProductApiKey;
    if (cached && cached.expiresAt > now) {
      resolved = cached.data;
    } else {
      resolved = await this.internalBilling
        .resolveProductApiKey(token)
        .catch(mapBillingAuthError);
      this.s2sKeyCache.set(keyHash, {
        data: resolved,
        expiresAt: now + this.ttlMs,
      });
    }

    return {
      mode: "s2s",
      productId: resolved.productId,
      productCode: resolved.productCode,
      principalKey: `s2s:${keyHash}`,
    };
  }
}
