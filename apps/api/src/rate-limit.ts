import { createHash } from "node:crypto";
import rateLimit from "@fastify/rate-limit";
import type { FastifyInstance } from "fastify";
import { createRedisClient, type RedisConnectionConfig } from "./redis.js";

export async function registerRateLimit(
  app: FastifyInstance,
  connection: RedisConnectionConfig,
) {
  const redis = createRedisClient(connection, { maxRetriesPerRequest: 1 });
  app.addHook("onClose", async () => {
    await redis.quit();
  });
  await app.register(rateLimit, {
    redis,
    max: (req) => {
      if (req.url.startsWith("/api/v1/internal/")) return 6000;
      if (req.url.startsWith("/api/v1/s2s/")) return 1200;
      return 120;
    },
    timeWindow: 60_000,
    keyGenerator: (req) => {
      const auth = req.headers.authorization;
      if (auth?.startsWith("Bearer ")) {
        const tokenHash = createHash("sha256")
          .update(auth.slice(7).trim())
          .digest("hex");
        if (req.url.startsWith("/api/v1/internal/")) {
          return `internal:${tokenHash}`;
        }
        if (req.url.startsWith("/api/v1/s2s/")) {
          return `s2s:${tokenHash}`;
        }
        if (
          req.url.startsWith("/api/v1/me") ||
          req.url.startsWith("/api/v1/admin")
        ) {
          return `bearer:${tokenHash}`;
        }
      }
      return req.ip;
    },
    errorResponseBuilder: () => ({ statusCode: 429, code: "RATE_LIMITED" }),
  });
}
