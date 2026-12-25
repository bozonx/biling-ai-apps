import "reflect-metadata";
import "dotenv/config";
import { NestFactory } from "@nestjs/core";
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from "@nestjs/platform-fastify";
import { config } from "./config.js";
import helmet from "@fastify/helmet";
import { AppModule } from "./module.js";

async function main() {
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter({
      logger: true,
      bodyLimit: 16 * 1024 * 1024,
      trustProxy: (_address: string, hop: number) => hop < 1,
    }),
  );
  // Only deploy behind one trusted proxy; restrict direct access to prevent IP spoofing.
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
      ],
    });
  }

  app.enableShutdownHooks();
  await app.listen(config.GATEWAY_PORT, "0.0.0.0");
}
main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
