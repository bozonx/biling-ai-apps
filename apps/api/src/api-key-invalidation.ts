import { Injectable, type OnModuleDestroy } from "@nestjs/common";
import { Redis } from "ioredis";
import { API_KEYS_INVALIDATION_CHANNEL } from "@billing/contracts";

export type ApiKeyInvalidationPayload =
  | { scope: "product_api_key"; keyHash?: string; productId?: string }
  | { scope: "pat"; keyId?: string; keyHash?: string; accountId?: string };

@Injectable()
export class ApiKeyInvalidationPublisher implements OnModuleDestroy {
  private publisher?: Redis;

  private getPublisher(): Redis | null {
    if (!this.publisher) {
      const host = process.env.REDIS_HOST?.trim();
      const port = Number(process.env.REDIS_PORT ?? 6379);
      if (!host || !Number.isFinite(port)) return null;
      this.publisher = new Redis({
        host,
        port,
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        retryStrategy: () => null,
      });
      this.publisher.on("error", () => undefined);
    }
    return this.publisher;
  }

  async publish(payload: ApiKeyInvalidationPayload): Promise<void> {
    const pub = this.getPublisher();
    if (!pub) return;
    try {
      if (pub.status === "wait") await pub.connect();
      await pub.publish(API_KEYS_INVALIDATION_CHANNEL, JSON.stringify(payload));
    } catch {
      // Cache still expires by TTL if Redis Pub/Sub is unavailable.
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.publisher) {
      try {
        await this.publisher.quit();
      } catch {
        this.publisher.disconnect();
      }
      this.publisher = undefined;
    }
  }
}
