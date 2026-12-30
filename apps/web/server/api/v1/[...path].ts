import { getRedisStore } from "../../utils/redis";
import {
  getRealmOidcConfig,
  isOidcConfigured,
  refreshOidcTokens,
} from "../../utils/oidc";
import { assertSameOrigin, resolveSessionSecret } from "../../utils/security";
import {
  clearSessionCookie,
  getValidSessionTokens,
  hasSessionCookie,
  readSessionIdFromCookie,
  type AuthRealm,
} from "../../utils/session";

// Same-origin proxy to the billing API, so the browser never needs CORS.
// Attaches the BFF OIDC access token from Redis when a session cookie is present.
export default defineEventHandler(async (event) => {
  const runtimeConfig = useRuntimeConfig(event);
  assertSameOrigin(event, runtimeConfig.publicOrigin);

  const pathname = event.path.split("?")[0] ?? event.path;
  if (
    pathname === "/api/v1/internal" ||
    pathname.startsWith("/api/v1/internal/")
  ) {
    throw createError({
      statusCode: 404,
      data: { code: "NOT_FOUND" },
      message: "Not found",
    });
  }
  const realm: AuthRealm =
    pathname === "/api/v1/admin" || pathname.startsWith("/api/v1/admin/")
      ? "admin"
      : "user";

  const incomingAuth = getHeader(event, "authorization");
  const allowDevAdminHeader =
    runtimeConfig.devAccountEnabled === true &&
    realm === "admin" &&
    incomingAuth === "Bearer dev-admin";

  const headers: Record<string, string | undefined> = {
    cookie: undefined,
    authorization: allowDevAdminHeader ? incomingAuth : undefined,
    "x-oidc-id-token": undefined,
  };

  if (hasSessionCookie(event, realm)) {
    const secret = resolveSessionSecret(runtimeConfig.sessionSecret);
    const sessionId = readSessionIdFromCookie(event, realm, secret);
    if (!sessionId) {
      clearSessionCookie(event, realm, runtimeConfig.cookieSecure);
      throw createError({
        statusCode: 401,
        data: {
          code: realm === "admin" ? "STAFF_AUTH_REQUIRED" : "AUTH_REQUIRED",
        },
        message: "Session expired",
      });
    }

    const store = getRedisStore(runtimeConfig);
    const oidcConfig = getRealmOidcConfig(runtimeConfig, realm);
    const tokens = await getValidSessionTokens({
      store,
      realm,
      sessionId,
      refreshFn: async (refreshToken) => {
        if (!isOidcConfigured(oidcConfig)) {
          throw new Error("OIDC_NOT_CONFIGURED");
        }
        return refreshOidcTokens(oidcConfig, refreshToken);
      },
    });

    if (!tokens) {
      clearSessionCookie(event, realm, runtimeConfig.cookieSecure);
      throw createError({
        statusCode: 401,
        data: {
          code: realm === "admin" ? "STAFF_AUTH_REQUIRED" : "AUTH_REQUIRED",
        },
        message: "Session expired",
      });
    }

    headers.authorization = `Bearer ${tokens.accessToken}`;
    if (realm === "user" && tokens.idToken) {
      headers["x-oidc-id-token"] = tokens.idToken;
    }
  }

  return proxyRequest(
    event,
    `${String(runtimeConfig.apiUrl).replace(/\/+$/, "")}${event.path}`,
    { headers },
  );
});
