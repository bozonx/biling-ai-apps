import { randomBytes } from "node:crypto";
import type { H3Event } from "h3";
import type { SessionStore } from "./redis";
import { signCookieValue, verifySignedCookieValue } from "./security";

export type AuthRealm = "user" | "admin";

export interface BffSession {
  realm: AuthRealm;
  accessToken: string;
  refreshToken?: string;
  idToken?: string;
  expiresAt: number;
  createdAt: number;
}

export const SESSION_CONFIG: Record<
  AuthRealm,
  {
    cookieName: string;
    txCookieName: string;
    txPath: string;
    ttlSec: number;
    keyPrefix: string;
  }
> = {
  user: {
    cookieName: "billing_user_sid",
    txCookieName: "billing_user_oidc_tx",
    txPath: "/auth",
    ttlSec: 7 * 86400,
    keyPrefix: "billing:web:session:user:",
  },
  admin: {
    cookieName: "billing_admin_sid",
    txCookieName: "billing_admin_oidc_tx",
    txPath: "/auth/admin",
    ttlSec: 12 * 3600,
    keyPrefix: "billing:web:session:admin:",
  },
};

const REFRESH_LEEWAY_MS = 60_000;
export interface ValidSessionTokens {
  accessToken: string;
  idToken?: string;
}

const inflightRefreshes = new Map<
  string,
  Promise<ValidSessionTokens | null>
>();

function sessionKey(realm: AuthRealm, sessionId: string): string {
  return `${SESSION_CONFIG[realm].keyPrefix}${sessionId}`;
}

export function readSessionIdFromCookie(
  event: H3Event,
  realm: AuthRealm,
  secret: string,
): string | null {
  const raw = getCookie(event, SESSION_CONFIG[realm].cookieName);
  return verifySignedCookieValue(raw, secret);
}

export function hasSessionCookie(event: H3Event, realm: AuthRealm): boolean {
  return Boolean(getCookie(event, SESSION_CONFIG[realm].cookieName));
}

export function setSessionCookie(
  event: H3Event,
  realm: AuthRealm,
  sessionId: string,
  secret: string,
  cookieSecure: boolean,
): void {
  const cfg = SESSION_CONFIG[realm];
  setCookie(event, cfg.cookieName, signCookieValue(sessionId, secret), {
    httpOnly: true,
    sameSite: "lax",
    secure: cookieSecure,
    path: "/",
    maxAge: cfg.ttlSec,
  });
}

export function clearSessionCookie(
  event: H3Event,
  realm: AuthRealm,
  cookieSecure: boolean,
): void {
  deleteCookie(event, SESSION_CONFIG[realm].cookieName, {
    httpOnly: true,
    sameSite: "lax",
    secure: cookieSecure,
    path: "/",
  });
}

export async function createBffSession(
  store: SessionStore,
  session: BffSession,
): Promise<string> {
  const sessionId = randomBytes(32).toString("base64url");
  await store.set(
    sessionKey(session.realm, sessionId),
    JSON.stringify(session),
    SESSION_CONFIG[session.realm].ttlSec,
  );
  return sessionId;
}

export async function readBffSession(
  store: SessionStore,
  realm: AuthRealm,
  sessionId: string,
): Promise<BffSession | null> {
  const raw = await store.get(sessionKey(realm, sessionId));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<BffSession>;
    if (
      parsed.realm !== realm ||
      typeof parsed.accessToken !== "string" ||
      typeof parsed.expiresAt !== "number"
    ) {
      return null;
    }
    return {
      realm: parsed.realm,
      accessToken: parsed.accessToken,
      ...(typeof parsed.refreshToken === "string"
        ? { refreshToken: parsed.refreshToken }
        : {}),
      ...(typeof parsed.idToken === "string"
        ? { idToken: parsed.idToken }
        : {}),
      expiresAt: parsed.expiresAt,
      createdAt:
        typeof parsed.createdAt === "number" ? parsed.createdAt : Date.now(),
    };
  } catch {
    return null;
  }
}

export async function updateBffSession(
  store: SessionStore,
  realm: AuthRealm,
  sessionId: string,
  session: BffSession,
): Promise<void> {
  await store.set(
    sessionKey(realm, sessionId),
    JSON.stringify(session),
    SESSION_CONFIG[realm].ttlSec,
  );
}

export async function deleteBffSession(
  store: SessionStore,
  realm: AuthRealm,
  sessionId: string,
): Promise<void> {
  await store.del(sessionKey(realm, sessionId));
}

function isPermanentRefreshError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as {
    error?: unknown;
    code?: unknown;
    status?: unknown;
    cause?: unknown;
  };
  const oauthError =
    typeof candidate.error === "string"
      ? candidate.error
      : typeof candidate.code === "string"
        ? candidate.code
        : undefined;
  if (oauthError === "invalid_grant" || oauthError === "invalid_token") {
    return true;
  }
  if (candidate.cause) {
    return isPermanentRefreshError(candidate.cause);
  }
  return false;
}

export async function getValidSessionTokens(params: {
  store: SessionStore;
  realm: AuthRealm;
  sessionId: string;
  nowMs?: number;
  refreshFn: (refreshToken: string) => Promise<{
    accessToken: string;
    refreshToken?: string;
    idToken?: string;
    expiresInSec?: number;
  }>;
}): Promise<ValidSessionTokens | null> {
  const nowMs = params.nowMs ?? Date.now();
  const session = await readBffSession(
    params.store,
    params.realm,
    params.sessionId,
  );
  if (!session) return null;

  if (nowMs < session.expiresAt - REFRESH_LEEWAY_MS) {
    return {
      accessToken: session.accessToken,
      ...(session.idToken !== undefined ? { idToken: session.idToken } : {}),
    };
  }

  if (!session.refreshToken) {
    await deleteBffSession(params.store, params.realm, params.sessionId);
    return null;
  }

  const inflightKey = `${params.realm}:${params.sessionId}`;
  const existing = inflightRefreshes.get(inflightKey);
  if (existing) {
    return existing;
  }

  const promise = (async () => {
    try {
      const refreshed = await params.refreshFn(session.refreshToken!);
      const nextSession: BffSession = {
        realm: params.realm,
        accessToken: refreshed.accessToken,
        refreshToken: refreshed.refreshToken ?? session.refreshToken,
        ...(refreshed.idToken !== undefined
          ? { idToken: refreshed.idToken }
          : session.idToken !== undefined
            ? { idToken: session.idToken }
            : {}),
        expiresAt:
          (params.nowMs ?? Date.now()) +
          (refreshed.expiresInSec ?? 3600) * 1000,
        createdAt: session.createdAt,
      };
      await updateBffSession(
        params.store,
        params.realm,
        params.sessionId,
        nextSession,
      );
      return {
        accessToken: nextSession.accessToken,
        ...(nextSession.idToken !== undefined
          ? { idToken: nextSession.idToken }
          : {}),
      };
    } catch (error) {
      if (isPermanentRefreshError(error)) {
        await deleteBffSession(params.store, params.realm, params.sessionId);
      }
      return null;
    } finally {
      inflightRefreshes.delete(inflightKey);
    }
  })();

  inflightRefreshes.set(inflightKey, promise);
  return promise;
}

export async function getValidAccessToken(params: {
  store: SessionStore;
  realm: AuthRealm;
  sessionId: string;
  nowMs?: number;
  refreshFn: (refreshToken: string) => Promise<{
    accessToken: string;
    refreshToken?: string;
    idToken?: string;
    expiresInSec?: number;
  }>;
}): Promise<string | null> {
  const tokens = await getValidSessionTokens(params);
  return tokens?.accessToken ?? null;
}
