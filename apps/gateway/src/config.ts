import { z } from "zod";
const optionalApiKey = z
  .string()
  .trim()
  .optional()
  .transform((value) => value || undefined);

export const gatewayConfigSchema = z.object({
  NODE_ENV: z.string().default("development"),
  DEV_ACCOUNT_ENABLED: z
    .enum(["true", "false"])
    .optional()
    .transform((value) => value === "true"),
  DEV_ACCOUNT_ID: optionalApiKey,
  GEMINI_API_KEY: optionalApiKey,
  OPENROUTER_API_KEY: optionalApiKey,
  OPENAI_API_KEY: optionalApiKey,
  ANTHROPIC_API_KEY: optionalApiKey,
  DEEPSEEK_API_KEY: optionalApiKey,
  DEEPGRAM_API_KEY: optionalApiKey,
  GROQ_API_KEY: optionalApiKey,
  GATEWAY_CORS_ORIGIN: optionalApiKey,
  GATEWAY_SERVICE_API_KEYS: optionalApiKey,
  USER_OIDC_ISSUER: optionalApiKey,
  USER_OIDC_AUDIENCE: optionalApiKey,
  USER_OIDC_JWKS_URL: optionalApiKey,
  USER_OIDC_USERINFO_URL: optionalApiKey,
  OIDC_PRODUCT_CLIENTS: optionalApiKey,
  BILLING_API_URL: z.url().default("http://localhost:3010"),
  DATABASE_URL: z.url(),
  REDIS_HOST: z.string().min(1),
  REDIS_PORT: z.coerce.number().int().positive().max(65535),
  GATEWAY_PORT: z.coerce.number().int().positive().max(65535),
});

export type GatewayConfig = z.infer<typeof gatewayConfigSchema>;

export function parseGatewayServiceApiKeys(
  raw: string | undefined = process.env.GATEWAY_SERVICE_API_KEYS,
): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((key) => key.trim())
    .filter((key) => key.length > 0);
}

export function parseOidcProductClients(
  raw: string | undefined = process.env.OIDC_PRODUCT_CLIENTS,
): Map<string, string> {
  const result = new Map<string, string>();
  if (!raw) return result;
  const trimmed = raw.trim();
  if (!trimmed) return result;

  if (trimmed.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [clientId, productCode] of Object.entries(parsed)) {
          if (typeof productCode === "string") {
            const c = clientId.trim();
            const p = productCode.trim();
            if (c && p) result.set(c, p);
          }
        }
      }
      return result;
    } catch {
      return result;
    }
  }

  for (const entry of trimmed.split(",")) {
    const sepIndex = entry.indexOf(":");
    if (sepIndex <= 0) continue;
    const clientId = entry.slice(0, sepIndex).trim();
    const productCode = entry.slice(sepIndex + 1).trim();
    if (clientId && productCode) {
      result.set(clientId, productCode);
    }
  }
  return result;
}

export function getGatewayConfig(): GatewayConfig {
  return gatewayConfigSchema.parse(process.env);
}

export const config = getGatewayConfig();
