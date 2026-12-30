import { getRedisStore } from "../../utils/redis";
import { logoutOidcSession } from "../../utils/oidc";
import { assertSameOrigin, enforceAuthRateLimit } from "../../utils/security";

export default defineEventHandler(async (event) => {
  const runtimeConfig = useRuntimeConfig(event);
  assertSameOrigin(event, runtimeConfig.publicOrigin);
  const store = getRedisStore(runtimeConfig);
  await enforceAuthRateLimit(event, store, "user-logout", 30, 60);

  const logoutUrl = await logoutOidcSession("user", event);
  return { logoutUrl };
});
