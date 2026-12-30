import { getRedisStore } from "../../utils/redis";
import {
  getRealmOidcConfig,
  isOidcConfigured,
  startOidcLogin,
} from "../../utils/oidc";
import { enforceAuthRateLimit } from "../../utils/security";

export default defineEventHandler(async (event) => {
  const runtimeConfig = useRuntimeConfig(event);
  const store = getRedisStore(runtimeConfig);
  await enforceAuthRateLimit(event, store, "user-login", 30, 60);

  if (!isOidcConfigured(getRealmOidcConfig(runtimeConfig, "user"))) {
    return sendRedirect(event, "/login?auth_error=SSO_UNAVAILABLE", 302);
  }

  try {
    const authUrl = await startOidcLogin("user", event);
    return sendRedirect(event, authUrl, 302);
  } catch {
    return sendRedirect(event, "/login?auth_error=SSO_FAILED", 302);
  }
});
