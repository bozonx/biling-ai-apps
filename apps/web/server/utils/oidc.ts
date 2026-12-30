import * as oidc from "openid-client";
import type { H3Event } from "h3";
import { getRedisStore } from "./redis";
import {
  resolveRequestOrigin,
  resolveSessionSecret,
  sanitizeRedirect,
  signCookieValue,
  verifySignedCookieValue,
} from "./security";
import {
  clearSessionCookie,
  createBffSession,
  deleteBffSession,
  readBffSession,
  readSessionIdFromCookie,
  SESSION_CONFIG,
  setSessionCookie,
  type AuthRealm,
} from "./session";

export interface OidcRealmConfig {
  issuer: string;
  audience: string;
  clientId: string;
  clientSecret: string;
  scopes: string;
}

interface OidcTxPayload {
  state: string;
  nonce: string;
  codeVerifier: string;
  redirect: string;
}

const TX_MAX_AGE_SEC = 600;
const discoveryCache = new Map<string, oidc.Configuration>();

export function isOidcConfigured(
  cfg: OidcRealmConfig | undefined | null,
): cfg is OidcRealmConfig {
  return Boolean(cfg?.issuer?.trim() && cfg?.clientId?.trim());
}

export function getRealmOidcConfig(
  runtimeConfig: ReturnType<typeof useRuntimeConfig>,
  realm: AuthRealm,
): OidcRealmConfig {
  return realm === "admin" ? runtimeConfig.staffOidc : runtimeConfig.userOidc;
}

function isLocalHttpIssuer(issuer: string): boolean {
  try {
    const parsed = new URL(issuer);
    return (
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost")
    );
  } catch {
    return false;
  }
}

async function getOidcConfiguration(
  cfg: OidcRealmConfig,
): Promise<oidc.Configuration> {
  const issuer = cfg.issuer.trim();
  const clientId = cfg.clientId.trim();
  const cacheKey = `${issuer}|${clientId}|${cfg.clientSecret ? "secret" : "public"}`;
  const cached = discoveryCache.get(cacheKey);
  if (cached) return cached;

  const clientAuth = cfg.clientSecret?.trim()
    ? oidc.ClientSecretPost(cfg.clientSecret.trim())
    : oidc.None();

  const options: oidc.DiscoveryRequestOptions = {};
  if (process.env.NODE_ENV !== "production" && isLocalHttpIssuer(issuer)) {
    options.execute = [oidc.allowInsecureRequests];
  }

  const config = await oidc.discovery(
    new URL(issuer),
    clientId,
    cfg.clientSecret?.trim() || undefined,
    clientAuth,
    options,
  );
  discoveryCache.set(cacheKey, config);
  return config;
}

function callbackPath(realm: AuthRealm): string {
  return realm === "admin" ? "/auth/admin/callback" : "/auth/callback";
}

function defaultRedirect(realm: AuthRealm): string {
  return realm === "admin" ? "/admin" : "/";
}

function postLogoutPath(realm: AuthRealm): string {
  return realm === "admin" ? "/admin" : "/login";
}

export function isValidRfc8707Resource(value: string): boolean {
  try {
    const parsed = new URL(value);
    return !parsed.search && !parsed.hash;
  } catch {
    return false;
  }
}

export async function startOidcLogin(
  realm: AuthRealm,
  event: H3Event,
): Promise<string> {
  const runtimeConfig = useRuntimeConfig(event);
  const cfg = getRealmOidcConfig(runtimeConfig, realm);
  if (!isOidcConfigured(cfg)) {
    throw new Error("OIDC_NOT_CONFIGURED");
  }
  const secret = resolveSessionSecret(runtimeConfig.sessionSecret);
  const oidcConfig = await getOidcConfiguration(cfg);

  const codeVerifier = oidc.randomPKCECodeVerifier();
  const codeChallenge = await oidc.calculatePKCECodeChallenge(codeVerifier);
  const state = oidc.randomState();
  const nonce = oidc.randomNonce();
  const query = getQuery(event);
  const redirect = sanitizeRedirect(query.redirect, defaultRedirect(realm));

  const txPayload: OidcTxPayload = { state, nonce, codeVerifier, redirect };
  const encodedTx = Buffer.from(JSON.stringify(txPayload), "utf8").toString(
    "base64url",
  );
  const realmSessionCfg = SESSION_CONFIG[realm];
  setCookie(
    event,
    realmSessionCfg.txCookieName,
    signCookieValue(encodedTx, secret),
    {
      httpOnly: true,
      sameSite: "lax",
      secure: runtimeConfig.cookieSecure,
      path: realmSessionCfg.txPath,
      maxAge: TX_MAX_AGE_SEC,
    },
  );

  const origin = resolveRequestOrigin(event, runtimeConfig.publicOrigin);
  const params: Record<string, string> = {
    redirect_uri: `${origin}${callbackPath(realm)}`,
    scope: cfg.scopes || "openid profile email offline_access",
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
    state,
    nonce,
  };
  const audience = cfg.audience?.trim();
  if (audience && isValidRfc8707Resource(audience)) {
    params.resource = audience;
  }

  return oidc.buildAuthorizationUrl(oidcConfig, params).href;
}

export async function completeOidcCallback(
  realm: AuthRealm,
  event: H3Event,
): Promise<{ redirect: string }> {
  const runtimeConfig = useRuntimeConfig(event);
  const cfg = getRealmOidcConfig(runtimeConfig, realm);
  if (!isOidcConfigured(cfg)) {
    throw new Error("OIDC_NOT_CONFIGURED");
  }
  const secret = resolveSessionSecret(runtimeConfig.sessionSecret);
  const realmSessionCfg = SESSION_CONFIG[realm];

  const rawTxCookie = getCookie(event, realmSessionCfg.txCookieName);
  deleteCookie(event, realmSessionCfg.txCookieName, {
    httpOnly: true,
    sameSite: "lax",
    secure: runtimeConfig.cookieSecure,
    path: realmSessionCfg.txPath,
  });

  const query = getQuery(event);
  if (typeof query.error === "string" && query.error.length > 0) {
    throw new Error("OIDC_CALLBACK_ERROR");
  }

  const verifiedTx = verifySignedCookieValue(rawTxCookie, secret);
  if (!verifiedTx) {
    throw new Error("OIDC_TX_INVALID");
  }

  let tx: OidcTxPayload;
  try {
    tx = JSON.parse(
      Buffer.from(verifiedTx, "base64url").toString("utf8"),
    ) as OidcTxPayload;
  } catch {
    throw new Error("OIDC_TX_INVALID");
  }

  const oidcConfig = await getOidcConfiguration(cfg);
  const origin = resolveRequestOrigin(event, runtimeConfig.publicOrigin);
  const currentUrl = new URL(event.path, origin);
  const audience = cfg.audience?.trim();
  const extraParams =
    audience && isValidRfc8707Resource(audience)
      ? { resource: audience }
      : undefined;

  const tokens = await oidc.authorizationCodeGrant(
    oidcConfig,
    currentUrl,
    {
      pkceCodeVerifier: tx.codeVerifier,
      expectedState: tx.state,
      expectedNonce: tx.nonce,
    },
    extraParams,
  );

  const expiresInSec = tokens.expiresIn() ?? 3600;
  const now = Date.now();
  const store = getRedisStore(runtimeConfig);
  const sessionId = await createBffSession(store, {
    realm,
    accessToken: tokens.access_token,
    ...(tokens.refresh_token ? { refreshToken: tokens.refresh_token } : {}),
    ...(tokens.id_token ? { idToken: tokens.id_token } : {}),
    expiresAt: now + expiresInSec * 1000,
    createdAt: now,
  });

  setSessionCookie(event, realm, sessionId, secret, runtimeConfig.cookieSecure);
  return {
    redirect: sanitizeRedirect(tx.redirect, defaultRedirect(realm)),
  };
}

export async function refreshOidcTokens(
  cfg: OidcRealmConfig,
  refreshToken: string,
): Promise<{
  accessToken: string;
  refreshToken?: string;
  idToken?: string;
  expiresInSec?: number;
}> {
  const oidcConfig = await getOidcConfiguration(cfg);
  const audience = cfg.audience?.trim();
  const extraParams =
    audience && isValidRfc8707Resource(audience)
      ? { resource: audience }
      : undefined;
  const tokens = await oidc.refreshTokenGrant(
    oidcConfig,
    refreshToken,
    extraParams,
  );
  return {
    accessToken: tokens.access_token,
    ...(tokens.refresh_token ? { refreshToken: tokens.refresh_token } : {}),
    ...(tokens.id_token ? { idToken: tokens.id_token } : {}),
    ...(tokens.expiresIn() !== undefined
      ? { expiresInSec: tokens.expiresIn() }
      : {}),
  };
}

export async function logoutOidcSession(
  realm: AuthRealm,
  event: H3Event,
): Promise<string | null> {
  const runtimeConfig = useRuntimeConfig(event);
  const secret = resolveSessionSecret(runtimeConfig.sessionSecret);
  const store = getRedisStore(runtimeConfig);
  const sessionId = readSessionIdFromCookie(event, realm, secret);

  let idToken: string | undefined;
  let refreshToken: string | undefined;
  if (sessionId) {
    try {
      const existing = await readBffSession(store, realm, sessionId);
      idToken = existing?.idToken;
      refreshToken = existing?.refreshToken;
    } catch {
      // Proceed to delete cookie even if Redis read fails.
    }
    try {
      await deleteBffSession(store, realm, sessionId);
    } catch {
      // Ignore cleanup errors on logout.
    }
  }
  clearSessionCookie(event, realm, runtimeConfig.cookieSecure);

  const cfg = getRealmOidcConfig(runtimeConfig, realm);
  if (!isOidcConfigured(cfg)) {
    return null;
  }

  try {
    const oidcConfig = await getOidcConfiguration(cfg);
    if (refreshToken && oidcConfig.serverMetadata().revocation_endpoint) {
      try {
        await oidc.tokenRevocation(oidcConfig, refreshToken, {
          token_type_hint: "refresh_token",
        });
      } catch {
        // Best-effort revocation; local logout and end_session must still proceed.
      }
    }
    if (!oidcConfig.serverMetadata().end_session_endpoint) {
      return null;
    }
    const origin = resolveRequestOrigin(event, runtimeConfig.publicOrigin);
    const params: Record<string, string> = {
      post_logout_redirect_uri: `${origin}${postLogoutPath(realm)}`,
    };
    if (idToken) {
      params.id_token_hint = idToken;
    }
    return oidc.buildEndSessionUrl(oidcConfig, params).href;
  } catch {
    return null;
  }
}
