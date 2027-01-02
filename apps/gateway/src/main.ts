import "reflect-metadata";
import "dotenv/config";
import { createHash } from "node:crypto";
import { NestFactory } from "@nestjs/core";
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from "@nestjs/platform-fastify";
import { config } from "./config.js";
import { createGatewayRedisClient } from "./redis.js";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import { WebSocketServer } from "ws";
import { gatewayLoggerOptions } from "./logging.js";
import { resolveCorsConfig } from "./cors.js";
import { AppModule, GatewayService } from "./module.js";
import { handleDeepgramLiveUpgrade, writeWsHttpError } from "./stt-deepgram.js";
import { handleGeminiLiveUpgrade } from "./live-google.js";

async function main() {
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter({
      logger: gatewayLoggerOptions,
      bodyLimit: 16 * 1024 * 1024,
      trustProxy: (_address: string, hop: number) => hop < 1,
    }),
  );
  // Only deploy behind one trusted proxy; restrict direct access to prevent IP spoofing.
  const fastify = app.getHttpAdapter().getInstance();
  fastify.addContentTypeParser(
    /^audio\//,
    { parseAs: "buffer" },
    (_req, body, done) => {
      done(null, body);
    },
  );
  fastify.addContentTypeParser(
    "application/octet-stream",
    { parseAs: "buffer" },
    (_req, body, done) => {
      done(null, body);
    },
  );
  app.setGlobalPrefix("api/v1", { exclude: ["health", "ready"] });
  await app.register(helmet);

  const rateLimitRedis = createGatewayRedisClient(
    {
      url: config.REDIS_URL,
      host: config.REDIS_HOST,
      port: config.REDIS_PORT,
    },
    {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
    },
  );
  rateLimitRedis.on("error", () => undefined);
  await rateLimitRedis.connect().catch(() => undefined);
  fastify.addHook("onClose", async () => {
    await rateLimitRedis.quit().catch(() => {
      rateLimitRedis.disconnect();
    });
  });
  fastify.addHook("onRoute", (routeOptions) => {
    if (routeOptions.url === "/api/v1/ws-ticket") {
      routeOptions.config = {
        ...routeOptions.config,
        rateLimit: { max: 30, timeWindow: 60_000 },
      };
    } else if (
      routeOptions.url !== "/health" &&
      routeOptions.url !== "/ready" &&
      routeOptions.url.startsWith("/api/v1/")
    ) {
      routeOptions.config = {
        ...routeOptions.config,
        rateLimit: { max: 300, timeWindow: 60_000 },
      };
    }
  });
  await fastify.register(rateLimit, {
    global: false,
    redis: rateLimitRedis,
    keyGenerator: (req) => {
      const auth = req.headers.authorization;
      if (auth?.startsWith("Bearer ")) {
        return `gw:${createHash("sha256").update(auth.slice(7).trim()).digest("hex")}`;
      }
      return req.ip;
    },
    errorResponseBuilder: () => ({ statusCode: 429, code: "RATE_LIMITED" }),
  });

  const corsConfig = resolveCorsConfig(config);
  if (corsConfig) {
    app.enableCors({
      origin: corsConfig.origins === "*" ? true : corsConfig.origins,
      methods: ["GET", "POST", "OPTIONS"],
      allowedHeaders: [
        "x-billing-request-id",
        "Authorization",
        "Content-Type",
        "Idempotency-Key",
        "X-Billing-Account-Id",
        "X-Billing-Feature-Id",
        "X-Billing-Product-Code",
        "X-Billing-Model",
        "X-Billing-Byok-Mode",
        "X-Billing-Allow-Purchased-Credits",
        "X-Byok-Api-Key",
      ],
    });
  }

  const gatewayService = app.get(GatewayService);
  const wss = new WebSocketServer({ noServer: true });
  const httpServer = app.getHttpServer();
  httpServer.on("upgrade", (req, socket, head) => {
    const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    if (pathname === "/api/v1/stt/deepgram/v1/listen") {
      void handleDeepgramLiveUpgrade(req, socket, head, gatewayService, wss);
      return;
    }
    if (
      pathname === "/api/v1/live/google" ||
      pathname === "/api/v1/stt/gemini-live"
    ) {
      void handleGeminiLiveUpgrade(req, socket, head, gatewayService, wss);
      return;
    }
    writeWsHttpError(socket, 404, "NOT_FOUND");
  });
  httpServer.on("close", () => {
    wss.close();
  });

  app.enableShutdownHooks();
  await app.listen(config.GATEWAY_PORT, "0.0.0.0");
}
main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
