import { getRedisStore } from "../../../utils/redis";
import { getRealmOidcConfig, isOidcConfigured } from "../../../utils/oidc";
import { resolveSessionSecret } from "../../../utils/security";
import {
  clearSessionCookie,
  readBffSession,
  readSessionIdFromCookie,
} from "../../../utils/session";

export default defineEventHandler(async (event) => {
  const runtimeConfig = useRuntimeConfig(event);
  const oidcEnabled = isOidcConfigured(
    getRealmOidcConfig(runtimeConfig, "admin"),
  );
  const devEnabled = runtimeConfig.devAccountEnabled === true;

  let authenticated = false;
  try {
    const secret = resolveSessionSecret(runtimeConfig.sessionSecret);
    const sessionId = readSessionIdFromCookie(event, "admin", secret);
    if (sessionId) {
      const store = getRedisStore(runtimeConfig);
      const session = await readBffSession(store, "admin", sessionId);
      if (session) {
        authenticated = true;
      } else {
        clearSessionCookie(event, "admin", runtimeConfig.cookieSecure);
      }
    }
  } catch {
    authenticated = false;
  }

  return {
    authenticated,
    mode: authenticated ? "oidc" : null,
    oidcEnabled,
    devEnabled,
  };
});
