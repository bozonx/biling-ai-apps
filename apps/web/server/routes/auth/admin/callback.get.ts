import { getRedisStore } from "../../../utils/redis";
import { completeOidcCallback } from "../../../utils/oidc";
import { enforceAuthRateLimit } from "../../../utils/security";

export default defineEventHandler(async (event) => {
  const runtimeConfig = useRuntimeConfig(event);
  const store = getRedisStore(runtimeConfig);
  await enforceAuthRateLimit(event, store, "admin-callback", 30, 60);

  try {
    const { redirect } = await completeOidcCallback("admin", event);
    return sendRedirect(event, redirect, 302);
  } catch {
    return sendRedirect(event, "/admin?auth_error=SSO_FAILED", 302);
  }
});
