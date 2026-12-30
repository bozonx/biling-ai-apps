import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { SessionStore } from "./redis";

export interface HttpEventLike {
  method?: string;
  node: {
    req: {
      headers?: Record<string, string | string[] | undefined>;
      socket?: { remoteAddress?: string };
    };
  };
}

function readHeader(event: HttpEventLike, name: string): string | undefined {
  const raw = event.node?.req?.headers?.[name.toLowerCase()];
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw)) return raw[0];
  return undefined;
}

function makeHttpError(statusCode: number, code: string, message: string) {
  return Object.assign(new Error(message), {
    statusCode,
    statusMessage: message,
    data: { code },
  });
}

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

let devEphemeralSecret: string | null = null;
let devSecretWarned = false;

export function resolveSessionSecret(configured: string | undefined): string {
  const trimmed = configured?.trim() ?? "";
  if (trimmed.length >= 32) {
    return trimmed;
  }
  if (process.env.NODE_ENV === "production") {
    throw makeHttpError(
      503,
      "SERVER_ERROR",
      "WEB_SESSION_SECRET must be set to at least 32 characters",
    );
  }
  if (!devEphemeralSecret) {
    devEphemeralSecret = randomBytes(32).toString("hex");
    if (!devSecretWarned) {
      devSecretWarned = true;
      console.warn(
        "[web-auth] WEB_SESSION_SECRET is missing or shorter than 32 chars; using an ephemeral dev secret.",
      );
    }
  }
  return devEphemeralSecret;
}

function hmacBase64Url(value: string, secret: string): string {
  return createHmac("sha256", secret).update(value).digest("base64url");
}

export function signCookieValue(value: string, secret: string): string {
  const signature = hmacBase64Url(value, secret);
  return `${value}.${signature}`;
}

export function verifySignedCookieValue(
  raw: string | undefined,
  secret: string,
): string | null {
  if (!raw) return null;
  const dot = raw.lastIndexOf(".");
  if (dot <= 0 || dot === raw.length - 1) return null;
  const value = raw.slice(0, dot);
  const signature = raw.slice(dot + 1);
  const expected = hmacBase64Url(value, secret);
  const sigBuf = Buffer.from(signature, "utf8");
  const expBuf = Buffer.from(expected, "utf8");
  if (sigBuf.length !== expBuf.length) return null;
  if (!timingSafeEqual(sigBuf, expBuf)) return null;
  return value;
}

export function sanitizeRedirect(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.startsWith("/\\")
  ) {
    return fallback;
  }
  return trimmed;
}

export function resolveRequestOrigin(
  event: HttpEventLike,
  publicOrigin?: string,
): string {
  const configured = publicOrigin?.trim();
  if (configured) {
    return configured.replace(/\/+$/, "");
  }
  const forwardedProto = readHeader(event, "x-forwarded-proto")
    ?.split(",")[0]
    ?.trim();
  const proto = forwardedProto || "http";
  const forwardedHost = readHeader(event, "x-forwarded-host")
    ?.split(",")[0]
    ?.trim();
  const host = forwardedHost || readHeader(event, "host") || "localhost";
  return `${proto}://${host}`;
}

export function assertSameOrigin(
  event: HttpEventLike,
  publicOrigin?: string,
): void {
  const method = (event.method || "GET").toUpperCase();
  if (!MUTATING_METHODS.has(method)) return;

  const origin = readHeader(event, "origin")?.trim();
  if (origin) {
    const expected = resolveRequestOrigin(event, publicOrigin);
    if (origin !== expected) {
      throw makeHttpError(403, "CSRF_ORIGIN_MISMATCH", "CSRF origin mismatch");
    }
    return;
  }

  const fetchSite = readHeader(event, "sec-fetch-site")?.trim().toLowerCase();
  if (fetchSite) {
    if (fetchSite !== "same-origin" && fetchSite !== "none") {
      throw makeHttpError(
        403,
        "CSRF_ORIGIN_MISMATCH",
        "CSRF fetch site mismatch",
      );
    }
    return;
  }

  const referer = readHeader(event, "referer")?.trim();
  if (referer) {
    const expected = resolveRequestOrigin(event, publicOrigin);
    let refererOrigin: string;
    try {
      refererOrigin = new URL(referer).origin;
    } catch {
      throw makeHttpError(403, "CSRF_ORIGIN_MISMATCH", "CSRF referer mismatch");
    }
    if (refererOrigin !== expected) {
      throw makeHttpError(403, "CSRF_ORIGIN_MISMATCH", "CSRF referer mismatch");
    }
    return;
  }

  if (process.env.NODE_ENV === "production") {
    throw makeHttpError(
      403,
      "CSRF_ORIGIN_MISMATCH",
      "Missing CSRF origin headers",
    );
  }
}

const memoryBuckets = new Map<string, { count: number; resetAt: number }>();

export async function enforceAuthRateLimit(
  event: HttpEventLike,
  store: SessionStore,
  bucket: string,
  limit = 30,
  windowSec = 60,
): Promise<void> {
  const forwardedFor = readHeader(event, "x-forwarded-for")
    ?.split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  const ip =
    readHeader(event, "x-real-ip")?.trim() ||
    (forwardedFor?.length
      ? forwardedFor[forwardedFor.length - 1]
      : undefined) ||
    event.node?.req?.socket?.remoteAddress ||
    "unknown";
  const key = `billing:web:rl:${bucket}:${ip}`;
  let count: number;
  try {
    count = await store.incrWithExpire(key, windowSec);
  } catch {
    const now = Date.now();
    const existing = memoryBuckets.get(key);
    if (!existing || existing.resetAt <= now) {
      memoryBuckets.set(key, { count: 1, resetAt: now + windowSec * 1000 });
      count = 1;
    } else {
      existing.count += 1;
      count = existing.count;
    }
  }
  if (count > limit) {
    throw makeHttpError(429, "RATE_LIMITED", "Too many auth requests");
  }
}
