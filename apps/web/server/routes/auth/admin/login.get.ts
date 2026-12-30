import { getRedisStore } from "../../../utils/redis";
import {
  getRealmOidcConfig,
  isOidcConfigured,
  startOidcLogin,
} from "../../../utils/oidc";
import { enforceAuthRateLimit } from "../../../utils/security";

export default defineEventHandler(async (event) => {
  const runtimeConfig = useRuntimeConfig(event);
  const store = getRedisStore(runtimeConfig);
  await enforceAuthRateLimit(event, store, "admin-login", 30, 60);

  if (!isOidcConfigured(getRealmOidcConfig(runtimeConfig, "admin"))) {
    return sendRedirect(event, "/admin?auth_error=SSO_UNAVAILABLE", 302);
  }

  try {
    const authUrl = await startOidcLogin("admin", event);
    return sendRedirect(event, authUrl, 302);
  } catch {
    return sendRedirect(event, "/admin?auth_error=SSO_FAILED", 302);
  }
});
