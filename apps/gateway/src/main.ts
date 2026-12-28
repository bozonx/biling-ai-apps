import "reflect-metadata";
import "dotenv/config";
import { NestFactory } from "@nestjs/core";
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from "@nestjs/platform-fastify";
import { config } from "./config.js";
import helmet from "@fastify/helmet";
import { WebSocketServer } from "ws";
import { AppModule, GatewayService } from "./module.js";
import { handleDeepgramLiveUpgrade, writeWsHttpError } from "./stt-deepgram.js";
import { handleGeminiLiveUpgrade } from "./live-google.js";

async function main() {
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter({
      logger: {
        redact: {
          paths: [
            "req.headers.authorization",
            "req.headers['x-byok-api-key']",
            "req.headers.cookie",
            "res.headers['set-cookie']",
            "*.apiKey",
            "*.secret",
            "*.secretEncrypted",
            "*.token",
          ],
          censor: "[REDACTED]",
        },
      },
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
  app.setGlobalPrefix("api/v1", { exclude: ["health"] });
  await app.register(helmet);

  const corsOrigin =
    config.GATEWAY_CORS_ORIGIN ??
    (config.NODE_ENV !== "production" && config.DEV_ACCOUNT_ENABLED
      ? "*"
      : undefined);
  if (corsOrigin) {
    app.enableCors({
      origin: corsOrigin === "*" ? true : corsOrigin,
      methods: ["GET", "POST", "OPTIONS"],
      allowedHeaders: [
        "Authorization",
        "Content-Type",
        "Idempotency-Key",
        "X-Billing-Account-Id",
        "X-Billing-Feature-Id",
        "X-Billing-Model",
        "X-Billing-Byok-Mode",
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
