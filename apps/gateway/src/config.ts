import { AI_PROVIDER_REGISTRY } from "@billing/contracts";
import { z } from "zod";
export { parseOidcProductClients } from "@billing/contracts";
export { createGatewayRedisClient, type GatewayRedisConfig } from "./redis.js";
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
  ...Object.fromEntries(
    Object.values(AI_PROVIDER_REGISTRY).flatMap(({ envKey }) =>
      envKey ? [[envKey, optionalApiKey]] : [],
    ),
  ),
  GATEWAY_CORS_ORIGIN: optionalApiKey,
  GATEWAY_SERVICE_API_KEYS: optionalApiKey,
  USER_OIDC_ISSUER: optionalApiKey,
  USER_OIDC_AUDIENCE: optionalApiKey,
  USER_OIDC_JWKS_URL: optionalApiKey,
  USER_OIDC_USERINFO_URL: optionalApiKey,
  OIDC_PRODUCT_CLIENTS: optionalApiKey,
  BILLING_API_URL: z.url().default("http://localhost:3010"),
  DATABASE_URL: z.url(),
  REDIS_URL: optionalApiKey,
  REDIS_HOST: z.string().min(1).default("localhost"),
  REDIS_PORT: z.coerce.number().int().positive().max(65535).default(6379),
  GATEWAY_PORT: z.coerce.number().int().positive().max(65535),
});

export type GatewayConfig = z.infer<typeof gatewayConfigSchema>;

export function envProviderKeys(config: Record<string, unknown>) {
  return Object.fromEntries(
    Object.values(AI_PROVIDER_REGISTRY).flatMap(({ id, envKey }) => {
      if (!envKey) return [];
      const value = config[envKey];
      return [[id, typeof value === "string" ? value : undefined]];
    }),
  );
}

export function parseGatewayServiceApiKeys(
  raw: string | undefined = process.env.GATEWAY_SERVICE_API_KEYS,
): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((key) => key.trim())
    .filter((key) => key.length > 0);
}

export function getGatewayConfig(): GatewayConfig {
  return gatewayConfigSchema.parse(process.env);
}

export const config = getGatewayConfig();
