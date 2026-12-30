import { Redis } from "ioredis";

export interface SessionStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSec: number): Promise<void>;
  del(key: string): Promise<void>;
  incrWithExpire(key: string, ttlSec: number): Promise<number>;
}

export interface RedisConfig {
  redisUrl?: string;
  redisHost?: string;
  redisPort?: number;
}

const INCR_WITH_EXPIRE_LUA =
  "local c = redis.call('INCR', KEYS[1]); if c == 1 or redis.call('TTL', KEYS[1]) == -1 then redis.call('EXPIRE', KEYS[1], tonumber(ARGV[1])) end; return c;";

class IoRedisStore implements SessionStore {
  private readonly client: Redis;

  constructor(config: RedisConfig) {
    const url = config.redisUrl?.trim();
    this.client = url
      ? new Redis(url, {
          lazyConnect: true,
          maxRetriesPerRequest: 2,
          enableOfflineQueue: false,
        })
      : new Redis({
          host: config.redisHost?.trim() || "localhost",
          port: config.redisPort || 6380,
          lazyConnect: true,
          maxRetriesPerRequest: 2,
          enableOfflineQueue: false,
        });
    this.client.on("error", () => undefined);
  }

  private async ensureConnected(): Promise<void> {
    if (this.client.status === "wait") {
      await this.client.connect();
    }
  }

  async get(key: string): Promise<string | null> {
    await this.ensureConnected();
    return this.client.get(key);
  }

  async set(key: string, value: string, ttlSec: number): Promise<void> {
    await this.ensureConnected();
    await this.client.set(key, value, "EX", Math.max(1, Math.floor(ttlSec)));
  }

  async del(key: string): Promise<void> {
    await this.ensureConnected();
    await this.client.del(key);
  }

  async incrWithExpire(key: string, ttlSec: number): Promise<number> {
    await this.ensureConnected();
    const safeTtl = Math.max(1, Math.floor(ttlSec));
    const count = await this.client.eval(
      INCR_WITH_EXPIRE_LUA,
      1,
      key,
      String(safeTtl),
    );
    return Number(count);
  }
}

let cachedKey: string | null = null;
let cachedStore: SessionStore | null = null;

export function getRedisStore(config: RedisConfig): SessionStore {
  const key = `${config.redisUrl ?? ""}|${config.redisHost ?? ""}|${config.redisPort ?? ""}`;
  if (cachedStore && cachedKey === key) {
    return cachedStore;
  }
  cachedKey = key;
  cachedStore = new IoRedisStore(config);
  return cachedStore;
}
