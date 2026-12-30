import { resolve } from "node:path";

try {
  process.loadEnvFile(resolve(import.meta.dirname, "../../.env"));
} catch {
  // Root .env is optional (in production containers env vars are injected directly).
}

export default defineNuxtConfig({
  compatibilityDate: "2026-11-15",
  modules: ["@nuxt/ui", "@pinia/nuxt", "@nuxtjs/i18n", "@nuxt/icon"],
  // The portal has nothing to render before the session is known.
  ssr: false,
  app: {
    head: {
      title: "Billing AI",
      meta: [{ name: "robots", content: "noindex, nofollow" }],
    },
  },
  runtimeConfig: {
    // Server-only: where the Nitro proxy forwards /api/v1/** (NUXT_API_URL).
    apiUrl:
      process.env.NUXT_API_URL ||
      process.env.BILLING_API_URL ||
      "http://localhost:3010",
    redisUrl: process.env.REDIS_URL || "",
    redisHost: process.env.REDIS_HOST || "localhost",
    redisPort: Number(process.env.REDIS_PORT || 6380),
    sessionSecret: process.env.WEB_SESSION_SECRET || "",
    publicOrigin: process.env.WEB_PUBLIC_ORIGIN || "",
    cookieSecure: process.env.WEB_COOKIE_SECURE
      ? process.env.WEB_COOKIE_SECURE === "true"
      : process.env.NODE_ENV === "production",
    devAccountEnabled:
      process.env.NODE_ENV !== "production" &&
      process.env.DEV_ACCOUNT_ENABLED === "true",
    userOidc: {
      issuer: process.env.USER_OIDC_ISSUER || "",
      audience: process.env.USER_OIDC_AUDIENCE || "",
      clientId: process.env.WEB_USER_OIDC_CLIENT_ID || "",
      clientSecret: process.env.WEB_USER_OIDC_CLIENT_SECRET || "",
      scopes:
        process.env.WEB_USER_OIDC_SCOPES ||
        "openid profile email offline_access",
    },
    staffOidc: {
      issuer: process.env.STAFF_OIDC_ISSUER || "",
      audience: process.env.STAFF_OIDC_AUDIENCE || "",
      clientId: process.env.WEB_STAFF_OIDC_CLIENT_ID || "",
      clientSecret: process.env.WEB_STAFF_OIDC_CLIENT_SECRET || "",
      scopes:
        process.env.WEB_STAFF_OIDC_SCOPES ||
        "openid profile email offline_access",
    },
    public: {
      // Product name shown in the UI (NUXT_PUBLIC_APP_NAME).
      appName: "Billing AI",
      // Shows the developer sign-in button (NUXT_PUBLIC_DEV_LOGIN_ENABLED).
      devLoginEnabled: false,
    },
  },
  i18n: {
    strategy: "no_prefix",
    defaultLocale: "ru",
    detectBrowserLanguage: {
      useCookie: true,
      cookieKey: "billing_locale",
    },
    locales: [
      { code: "ru", language: "ru", name: "Русский", file: "ru.json" },
      {
        code: "en-US",
        language: "en-US",
        name: "English (US)",
        file: "en-US.json",
      },
    ],
  },
  colorMode: { preference: "system", storageKey: "billing-color-mode" },
  css: ["~/assets/main.css"],
  devtools: { enabled: false },
});
