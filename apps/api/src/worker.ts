import { logger, nestLogger } from "./logging.js";
import "reflect-metadata";
import "dotenv/config";
import { config } from "./config.js";
import { resolveRedisConnection, toBullMqConnection } from "./redis.js";
import { startMaintenanceQueue } from "./maintenance-queue.js";
import { NestFactory } from "@nestjs/core";
import { cleanUpTechnicalData } from "./data-retention.js";
import { Database } from "./database.js";
import { WalletService } from "./wallet.js";
import { WebhookOutboxService } from "./webhooks.js";
import {
  Inject,
  Injectable,
  Module,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from "@nestjs/common";

@Injectable()
class HoldExpiryWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private close?: () => Promise<void>;
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(WalletService) private readonly wallets: WalletService,
    @Inject(WebhookOutboxService)
    private readonly webhooks: WebhookOutboxService,
  ) {}
  async onApplicationBootstrap() {
    const redisConnection = resolveRedisConnection(config) ?? {
      host: config.REDIS_HOST,
      port: config.REDIS_PORT,
    };
    this.close = await startMaintenanceQueue(
      toBullMqConnection(redisConnection),
      async () => {
        await this.wallets.expireHolds();
        await this.wallets.maintainWallets();
        try {
          await this.wallets.cleanupExpiredKeysAndWindows();
        } catch (error) {
          logger.error(
            { errorType: error instanceof Error ? error.name : "Unknown" },
            "Expired key and limit window cleanup failed",
          );
        }
        try {
          await this.webhooks.processPendingDeliveries();
        } catch (error) {
          logger.error(
            { errorType: error instanceof Error ? error.name : "Unknown" },
            "Webhook delivery batch failed",
          );
        }
      },
      (error) =>
        logger.error({ errorType: error.name }, "Maintenance job failed"),
      () => cleanUpTechnicalData(this.db),
    );
  }
  async onModuleDestroy() {
    await this.close?.();
  }
}
@Module({
  providers: [Database, WalletService, WebhookOutboxService, HoldExpiryWorker],
})
class WorkerModule {}
NestFactory.createApplicationContext(WorkerModule, { logger: nestLogger })
  .then((app) => app.enableShutdownHooks())
  .catch((error: unknown) => {
    logger.error(
      { errorType: error instanceof Error ? error.name : "Unknown" },
      "Worker startup failed",
    );
    process.exit(1);
  });
