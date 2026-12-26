import { createHash } from "node:crypto";
import rateLimit from "@fastify/rate-limit";
import { Redis } from "ioredis";
import type { FastifyInstance } from "fastify";

export async function registerRateLimit(
  app: FastifyInstance,
  connection: { host: string; port: number },
) {
  const redis = new Redis({ ...connection, maxRetriesPerRequest: 1 });
  app.addHook("onClose", async () => {
    await redis.quit();
  });
  await app.register(rateLimit, {
    redis,
    max: (req) => (req.url.startsWith("/api/v1/s2s/") ? 1200 : 120),
    timeWindow: 60_000,
    keyGenerator: (req) => {
      const auth = req.headers.authorization;
      if (req.url.startsWith("/api/v1/s2s/") && auth?.startsWith("Bearer ")) {
        return `s2s:${createHash("sha256").update(auth.slice(7)).digest("hex")}`;
      }
      return req.ip;
    },
    errorResponseBuilder: () => ({ statusCode: 429, code: "RATE_LIMITED" }),
  });
}
