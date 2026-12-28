import { createHash } from "node:crypto";
import { Redis } from "ioredis";
import { BillingClient } from "@billing/client";
import type {
  ProviderCredentialConfig,
  ResolvedProviderCredential,
} from "@billing/contracts";

function hashApiKey(apiKey: string): string {
  return createHash("sha256").update(apiKey).digest("hex");
}

export const CREDENTIALS_INVALIDATION_CHANNEL =
  "billing:credentials:invalidate";

const DEFAULT_TTL_MS = 45_000;

export type InvalidationMessage =
  | { scope: "product"; productId: string; provider?: string }
  | {
      scope: "account";
      accountId: string;
      productId?: string;
      provider?: string;
    };

export interface PlatformCredentialsSnapshot {
  keys: Record<string, string | undefined>;
  configs: Record<string, ProviderCredentialConfig | null | undefined>;
}

export class CredentialCache {
  private subscriber?: Redis;
  private productCache = new Map<
    string,
    {
      productId: string;
      credentials: Map<string, ResolvedProviderCredential>;
      expiresAt: number;
    }
  >();
  private accountCache = new Map<
    string,
    { credential: ResolvedProviderCredential | null; expiresAt: number }
  >();

  constructor(
    private readonly billing: BillingClient,
    private readonly redisConfig?: { host: string; port: number },
    private readonly ttlMs: number = DEFAULT_TTL_MS,
  ) {}

  async start() {
    if (!this.redisConfig || this.subscriber) return;
    let sub: Redis | undefined;
    try {
      sub = new Redis({
        host: this.redisConfig.host,
        port: this.redisConfig.port,
        lazyConnect: true,
        maxRetriesPerRequest: 1,
      });
      sub.on("error", () => undefined);
      sub.on("message", (_channel, message) => {
        this.handleInvalidationMessage(message);
      });
      await sub.connect();
      await sub.subscribe(CREDENTIALS_INVALIDATION_CHANNEL);
      this.subscriber = sub;
    } catch {
      sub?.disconnect();
      // Cache still refreshes by TTL if Redis Pub/Sub is unavailable.
    }
  }

  async close() {
    if (!this.subscriber) return;
    const sub = this.subscriber;
    this.subscriber = undefined;
    try {
      await sub.unsubscribe(CREDENTIALS_INVALIDATION_CHANNEL);
      await sub.quit();
    } catch {
      sub.disconnect();
    }
  }

  handleInvalidationMessage(raw: string) {
    try {
      const parsed = JSON.parse(raw) as InvalidationMessage;
      this.invalidate(parsed);
    } catch {
      // Ignore malformed pub/sub payloads.
    }
  }

  invalidate(message: InvalidationMessage) {
    if (message.scope === "product") {
      for (const [keyHash, entry] of this.productCache.entries()) {
        if (entry.productId === message.productId) {
          this.productCache.delete(keyHash);
        }
      }
      return;
    }
    if (message.scope === "account") {
      if (message.provider) {
        const suffix = `:${message.accountId}:${message.provider}`;
        for (const key of this.accountCache.keys()) {
          if (key.endsWith(suffix)) {
            this.accountCache.delete(key);
          }
        }
        return;
      }
      const segment = `:${message.accountId}:`;
      for (const key of this.accountCache.keys()) {
        if (key.includes(segment)) {
          this.accountCache.delete(key);
        }
      }
    }
  }

  async getPlatformCredentials(
    apiKey: string,
    envKeys: Record<string, string | undefined>,
  ): Promise<PlatformCredentialsSnapshot> {
    const mergedKeys: Record<string, string | undefined> = { ...envKeys };
    const configs: Record<string, ProviderCredentialConfig | null | undefined> =
      {};
    if (!apiKey) {
      return { keys: mergedKeys, configs };
    }

    const keyHash = hashApiKey(apiKey);
    const now = Date.now();
    let cached = this.productCache.get(keyHash);
    if (!cached || cached.expiresAt <= now) {
      try {
        const result = await this.billing.productCredentials(apiKey);
        const map = new Map<string, ResolvedProviderCredential>();
        for (const cred of result.credentials) {
          map.set(cred.provider, cred);
        }
        cached = {
          productId: result.productId,
          credentials: map,
          expiresAt: now + this.ttlMs,
        };
        this.productCache.set(keyHash, cached);
      } catch {
        // Gracefully fall back to .env defaults if billing credentials endpoint
        // is unavailable or API key does not have credentials:read scope.
        return { keys: mergedKeys, configs };
      }
    }

    for (const [provider, cred] of cached.credentials.entries()) {
      mergedKeys[provider] = cred.apiKey;
      if (cred.config) {
        configs[provider] = cred.config;
      }
    }
    return { keys: mergedKeys, configs };
  }

  async getAccountCredential(
    apiKey: string,
    accountId: string,
    provider: string,
  ): Promise<ResolvedProviderCredential | null> {
    if (!apiKey) return null;
    const cacheKey = `${hashApiKey(apiKey)}:${accountId}:${provider}`;
    const now = Date.now();
    const cached = this.accountCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return cached.credential;
    }
    const result = await this.billing.accountCredential(
      accountId,
      provider,
      apiKey,
    );
    this.accountCache.set(cacheKey, {
      credential: result.credential,
      expiresAt: now + this.ttlMs,
    });
    return result.credential;
  }
}
