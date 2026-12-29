import { Injectable } from "@nestjs/common";
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";

export interface OidcVerifierConfig {
  issuer: string;
  audience: string;
  jwksUrl: string;
  userinfoUrl?: string;
}

export interface VerifiedOidcClaims {
  issuer: string;
  subject: string;
  audience: string;
  clientId?: string;
  email?: string;
  emailVerified?: boolean;
  name?: string;
  payload: JWTPayload;
}

export interface OidcUserInfo {
  email?: string;
  emailVerified?: boolean;
  name?: string;
}

const DEFAULT_TIMEOUT_MS = 3000;

function extractOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : undefined;
}

function extractOptionalBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

export function readUserOidcConfig(): OidcVerifierConfig | null {
  const issuer = process.env.USER_OIDC_ISSUER?.trim();
  const audience = process.env.USER_OIDC_AUDIENCE?.trim();
  const jwksUrl = process.env.USER_OIDC_JWKS_URL?.trim();
  const userinfoUrl = process.env.USER_OIDC_USERINFO_URL?.trim();
  if (!issuer || !audience || !jwksUrl) return null;
  return {
    issuer,
    audience,
    jwksUrl,
    ...(userinfoUrl ? { userinfoUrl } : {}),
  };
}

export function readStaffOidcConfig(): OidcVerifierConfig | null {
  const issuer = process.env.STAFF_OIDC_ISSUER?.trim();
  const audience = process.env.STAFF_OIDC_AUDIENCE?.trim();
  const jwksUrl = process.env.STAFF_OIDC_JWKS_URL?.trim();
  if (!issuer || !audience || !jwksUrl) return null;
  return { issuer, audience, jwksUrl };
}

export function parseOidcProductClients(
  raw: string | undefined = process.env.OIDC_PRODUCT_CLIENTS,
): Map<string, string> {
  const result = new Map<string, string>();
  if (!raw) return result;
  const trimmed = raw.trim();
  if (!trimmed) return result;

  if (trimmed.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [clientId, productCode] of Object.entries(parsed)) {
          if (typeof productCode === "string") {
            const c = clientId.trim();
            const p = productCode.trim();
            if (c && p) result.set(c, p);
          }
        }
      }
      return result;
    } catch {
      return result;
    }
  }

  for (const entry of trimmed.split(",")) {
    const sepIndex = entry.indexOf(":");
    if (sepIndex <= 0) continue;
    const clientId = entry.slice(0, sepIndex).trim();
    const productCode = entry.slice(sepIndex + 1).trim();
    if (clientId && productCode) {
      result.set(clientId, productCode);
    }
  }
  return result;
}

@Injectable()
export class OidcJwtVerifier {
  private readonly jwksCache = new Map<
    string,
    ReturnType<typeof createRemoteJWKSet>
  >();
  private readonly userinfoEndpointCache = new Map<string, string | null>();

  private getJwks(jwksUrl: string): ReturnType<typeof createRemoteJWKSet> {
    let jwks = this.jwksCache.get(jwksUrl);
    if (!jwks) {
      jwks = createRemoteJWKSet(new URL(jwksUrl));
      this.jwksCache.set(jwksUrl, jwks);
    }
    return jwks;
  }

  async verify(
    token: string,
    config: OidcVerifierConfig,
  ): Promise<VerifiedOidcClaims> {
    const jwks = this.getJwks(config.jwksUrl);
    const { payload } = await jwtVerify(token, jwks, {
      issuer: config.issuer,
      audience: config.audience,
      algorithms: ["RS256", "ES256"],
      requiredClaims: ["sub", "exp"],
    });
    const subject = payload.sub!;
    const clientId =
      extractOptionalString(payload.azp) ??
      extractOptionalString(payload.client_id);
    const email = extractOptionalString(payload.email);
    const emailVerified = extractOptionalBoolean(payload.email_verified);
    const name = extractOptionalString(payload.name);

    return {
      issuer: config.issuer,
      subject,
      audience: config.audience,
      ...(clientId !== undefined ? { clientId } : {}),
      ...(email !== undefined ? { email } : {}),
      ...(emailVerified !== undefined ? { emailVerified } : {}),
      ...(name !== undefined ? { name } : {}),
      payload,
    };
  }

  private async resolveUserInfoEndpoint(
    config: OidcVerifierConfig,
  ): Promise<string | null> {
    if (config.userinfoUrl) return config.userinfoUrl;
    if (this.userinfoEndpointCache.has(config.issuer)) {
      return this.userinfoEndpointCache.get(config.issuer) ?? null;
    }
    try {
      const discoveryUrl = `${config.issuer.replace(/\/+$/, "")}/.well-known/openid-configuration`;
      const response = await fetch(discoveryUrl, {
        method: "GET",
        signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
        headers: { accept: "application/json" },
      });
      if (!response.ok) {
        this.userinfoEndpointCache.set(config.issuer, null);
        return null;
      }
      const data = (await response.json()) as Record<string, unknown>;
      const endpoint = extractOptionalString(data.userinfo_endpoint) ?? null;
      this.userinfoEndpointCache.set(config.issuer, endpoint);
      return endpoint;
    } catch {
      return null;
    }
  }

  async fetchUserInfo(
    accessToken: string,
    config: OidcVerifierConfig,
  ): Promise<OidcUserInfo | null> {
    const endpoint = await this.resolveUserInfoEndpoint(config);
    if (!endpoint) return null;
    try {
      const response = await fetch(endpoint, {
        method: "GET",
        signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
        headers: {
          authorization: `Bearer ${accessToken}`,
          accept: "application/json",
        },
      });
      if (!response.ok) return null;
      const data = (await response.json()) as Record<string, unknown>;
      const email = extractOptionalString(data.email);
      const emailVerified = extractOptionalBoolean(data.email_verified);
      const name = extractOptionalString(data.name);
      return {
        ...(email !== undefined ? { email } : {}),
        ...(emailVerified !== undefined ? { emailVerified } : {}),
        ...(name !== undefined ? { name } : {}),
      };
    } catch {
      return null;
    }
  }
}
