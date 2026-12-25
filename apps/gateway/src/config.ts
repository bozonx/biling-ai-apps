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
  BILLING_API_URL: z.url().default("http://localhost:3010"),
  BILLING_API_KEY: optionalApiKey,
  GATEWAY_API_KEY: optionalApiKey,
  DATABASE_URL: z.url(),
  REDIS_HOST: z.string().min(1),
  REDIS_PORT: z.coerce.number().int().positive().max(65535),
  GATEWAY_PORT: z.coerce.number().int().positive().max(65535),
});

export type GatewayConfig = z.infer<typeof gatewayConfigSchema>;

export function getGatewayConfig(): GatewayConfig {
  return gatewayConfigSchema.parse(process.env);
}

export const config = getGatewayConfig();
