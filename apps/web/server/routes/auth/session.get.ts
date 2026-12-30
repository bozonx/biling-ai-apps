import { getRedisStore } from "../../utils/redis";
import { getRealmOidcConfig, isOidcConfigured } from "../../utils/oidc";
import { resolveSessionSecret } from "../../utils/security";
import {
  clearSessionCookie,
  readBffSession,
  readSessionIdFromCookie,
} from "../../utils/session";

export default defineEventHandler(async (event) => {
  const runtimeConfig = useRuntimeConfig(event);
  const oidcEnabled = isOidcConfigured(
    getRealmOidcConfig(runtimeConfig, "user"),
  );
  const devEnabled = runtimeConfig.devAccountEnabled === true;

  let authenticated = false;
  try {
    const secret = resolveSessionSecret(runtimeConfig.sessionSecret);
    const sessionId = readSessionIdFromCookie(event, "user", secret);
    if (sessionId) {
      const store = getRedisStore(runtimeConfig);
      const session = await readBffSession(store, "user", sessionId);
      if (session) {
        authenticated = true;
      } else {
        clearSessionCookie(event, "user", runtimeConfig.cookieSecure);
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
