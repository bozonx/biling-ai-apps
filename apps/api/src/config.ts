import { z } from "zod";
export {
  createRedisClient,
  resolveRedisConnection,
  toBullMqConnection,
  type RedisConnectionConfig,
} from "./redis.js";

const optionalUrl = z
  .string()
  .trim()
  .optional()
  .transform((v) => v || undefined);

export const config = z
  .object({
    DATABASE_URL: z.url(),
    REDIS_URL: optionalUrl,
    REDIS_HOST: z.string().min(1).default("localhost"),
    REDIS_PORT: z.coerce.number().int().positive().max(65535).default(6379),
    API_PORT: z.coerce.number().int().positive().max(65535),
  })
  .parse(process.env);
