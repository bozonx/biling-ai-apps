import { Redis, type RedisOptions } from "ioredis";

export interface RedisConnectionConfig {
  url?: string;
  host?: string;
  port?: number;
  username?: string;
  password?: string;
  db?: number;
  tls?: Record<string, never>;
}

export function resolveRedisConnection(
  env: {
    REDIS_URL?: string;
    REDIS_HOST?: string;
    REDIS_PORT?: string | number;
  } = process.env,
): RedisConnectionConfig | null {
  const urlRaw = env.REDIS_URL?.trim();
  if (urlRaw) {
    let parsed: URL;
    try {
      parsed = new URL(urlRaw);
    } catch {
      return null;
    }
    if (parsed.protocol !== "redis:" && parsed.protocol !== "rediss:") {
      return null;
    }
    const dbSegment = parsed.pathname.replace(/^\/+/, "");
    const db =
      dbSegment.length > 0 && /^\d+$/.test(dbSegment)
        ? Number.parseInt(dbSegment, 10)
        : undefined;
    return {
      url: urlRaw,
      host: parsed.hostname || "localhost",
      port: parsed.port ? Number.parseInt(parsed.port, 10) : 6379,
      ...(parsed.username
        ? { username: decodeURIComponent(parsed.username) }
        : {}),
      ...(parsed.password
        ? { password: decodeURIComponent(parsed.password) }
        : {}),
      ...(db !== undefined ? { db } : {}),
      ...(parsed.protocol === "rediss:" ? { tls: {} } : {}),
    };
  }

  const host = env.REDIS_HOST?.trim();
  const portRaw = env.REDIS_PORT;
  if (!host) return null;
  const port =
    typeof portRaw === "number"
      ? portRaw
      : portRaw?.trim()
        ? Number.parseInt(portRaw.trim(), 10)
        : 6379;
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
  return { host, port };
}

export function createRedisClient(
  connection: RedisConnectionConfig,
  options: RedisOptions = {},
): Redis {
  if (connection.url) {
    return new Redis(connection.url, options);
  }
  return new Redis({
    host: connection.host ?? "localhost",
    port: connection.port ?? 6379,
    ...options,
  });
}

export function toBullMqConnection(connection: RedisConnectionConfig): {
  host: string;
  port: number;
  username?: string;
  password?: string;
  db?: number;
  tls?: Record<string, never>;
} {
  return {
    host: connection.host ?? "localhost",
    port: connection.port ?? 6379,
    ...(connection.username ? { username: connection.username } : {}),
    ...(connection.password ? { password: connection.password } : {}),
    ...(connection.db !== undefined ? { db: connection.db } : {}),
    ...(connection.tls ? { tls: connection.tls } : {}),
  };
}
