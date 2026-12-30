import { Redis, type RedisOptions } from "ioredis";

export interface GatewayRedisConfig {
  url?: string;
  host: string;
  port: number;
}

export function createGatewayRedisClient(
  cfg: GatewayRedisConfig,
  options: RedisOptions = {},
): Redis {
  if (cfg.url?.trim()) {
    return new Redis(cfg.url.trim(), options);
  }
  return new Redis({
    host: cfg.host,
    port: cfg.port,
    ...options,
  });
}
