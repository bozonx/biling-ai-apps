import { describe, expect, it, vi } from "vitest";
import type { H3Event } from "h3";
import type { SessionStore } from "../server/utils/redis";
import {
  assertSameOrigin,
  enforceAuthRateLimit,
  sanitizeRedirect,
  signCookieValue,
  verifySignedCookieValue,
} from "../server/utils/security";
import { isValidRfc8707Resource } from "../server/utils/oidc";
import {
  createBffSession,
  getValidAccessToken,
  readBffSession,
} from "../server/utils/session";

function createMemoryStore(): SessionStore {
  const data = new Map<string, string>();
  const counters = new Map<string, number>();
  return {
    async get(key) {
      return data.get(key) ?? null;
    },
    async set(key, value) {
      data.set(key, value);
    },
    async del(key) {
      data.delete(key);
    },
    async incrWithExpire(key) {
      const next = (counters.get(key) ?? 0) + 1;
      counters.set(key, next);
      return next;
    },
  };
}

function createFakeEvent(params: {
  method?: string;
  headers?: Record<string, string>;
}): H3Event {
  return {
    method: params.method ?? "GET",
    node: {
      req: {
        headers: params.headers ?? {},
        socket: { remoteAddress: "127.0.0.1" },
      },
    },
  } as unknown as H3Event;
}

describe("BFF cookie signing", () => {
  const secret = "a-very-long-test-secret-with-32-plus-chars";

  it("verifies a validly signed cookie value", () => {
    const signed = signCookieValue("session-123", secret);
    expect(verifySignedCookieValue(signed, secret)).toBe("session-123");
  });

  it("rejects tampered values or wrong secrets", () => {
    const signed = signCookieValue("session-123", secret);
    expect(verifySignedCookieValue(`tampered-${signed}`, secret)).toBeNull();
    expect(
      verifySignedCookieValue(signed, "another-very-long-test-secret-32-chars"),
    ).toBeNull();
    expect(verifySignedCookieValue("no-dot-here", secret)).toBeNull();
    expect(verifySignedCookieValue(undefined, secret)).toBeNull();
  });
});

describe("sanitizeRedirect", () => {
  it("allows safe relative paths and rejects open redirects", () => {
    expect(sanitizeRedirect("/operations?tab=1", "/")).toBe(
      "/operations?tab=1",
    );
    expect(sanitizeRedirect("/admin/products", "/admin")).toBe(
      "/admin/products",
    );
    expect(sanitizeRedirect("//evil.com/path", "/")).toBe("/");
    expect(sanitizeRedirect("https://evil.com/path", "/")).toBe("/");
    expect(sanitizeRedirect("/\\evil.com", "/")).toBe("/");
    expect(sanitizeRedirect(undefined, "/admin")).toBe("/admin");
  });
});

describe("assertSameOrigin", () => {
  it("allows GET requests without Origin header", () => {
    expect(() =>
      assertSameOrigin(createFakeEvent({ method: "GET" })),
    ).not.toThrow();
  });

  it("allows POST requests with matching Origin", () => {
    const event = createFakeEvent({
      method: "POST",
      headers: {
        origin: "https://billing.example.com",
        host: "billing.example.com",
        "x-forwarded-proto": "https",
      },
    });
    expect(() =>
      assertSameOrigin(event, "https://billing.example.com"),
    ).not.toThrow();
  });

  it("rejects POST requests with mismatched Origin", () => {
    const event = createFakeEvent({
      method: "POST",
      headers: {
        origin: "https://evil.example.com",
        host: "billing.example.com",
        "x-forwarded-proto": "https",
      },
    });
    expect(() =>
      assertSameOrigin(event, "https://billing.example.com"),
    ).toThrow(/CSRF origin mismatch/);
  });

  it("rejects POST requests without Origin when Sec-Fetch-Site is cross-site", () => {
    const event = createFakeEvent({
      method: "POST",
      headers: {
        "sec-fetch-site": "cross-site",
      },
    });
    expect(() => assertSameOrigin(event)).toThrow(/CSRF fetch site mismatch/);
  });

  it("allows POST requests with matching Referer when Origin and Sec-Fetch-Site are absent", () => {
    const event = createFakeEvent({
      method: "POST",
      headers: {
        referer: "https://billing.example.com/admin/products",
      },
    });
    expect(() =>
      assertSameOrigin(event, "https://billing.example.com"),
    ).not.toThrow();
  });

  it("rejects POST requests with mismatched or invalid Referer", () => {
    const mismatched = createFakeEvent({
      method: "POST",
      headers: {
        referer: "https://evil.example.com/attack",
      },
    });
    expect(() =>
      assertSameOrigin(mismatched, "https://billing.example.com"),
    ).toThrow(/CSRF referer mismatch/);

    const invalid = createFakeEvent({
      method: "POST",
      headers: {
        referer: "not-a-valid-url",
      },
    });
    expect(() =>
      assertSameOrigin(invalid, "https://billing.example.com"),
    ).toThrow(/CSRF referer mismatch/);
  });

  it("rejects POST requests in production when Origin, Sec-Fetch-Site, and Referer are all missing", () => {
    const previousEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      const event = createFakeEvent({ method: "POST", headers: {} });
      expect(() =>
        assertSameOrigin(event, "https://billing.example.com"),
      ).toThrow(/Missing CSRF origin headers/);
    } finally {
      process.env.NODE_ENV = previousEnv;
    }
  });
});

describe("getValidAccessToken", () => {
  it("returns cached access token without calling refresh when still valid", async () => {
    const store = createMemoryStore();
    const now = 1_700_000_000_000;
    const sessionId = await createBffSession(store, {
      realm: "user",
      accessToken: "fresh-token",
      refreshToken: "refresh-1",
      expiresAt: now + 300_000,
      createdAt: now,
    });
    const refreshFn = vi.fn();

    const token = await getValidAccessToken({
      store,
      realm: "user",
      sessionId,
      nowMs: now,
      refreshFn,
    });

    expect(token).toBe("fresh-token");
    expect(refreshFn).not.toHaveBeenCalled();
  });

  it("deduplicates concurrent refreshes and keeps existing refresh token when omitted", async () => {
    const store = createMemoryStore();
    const now = 1_700_000_000_000;
    const sessionId = await createBffSession(store, {
      realm: "user",
      accessToken: "expiring-token",
      refreshToken: "refresh-initial",
      expiresAt: now + 10_000,
      createdAt: now,
    });
    const refreshFn = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
      return {
        accessToken: "renewed-token",
        expiresInSec: 3600,
      };
    });

    const [t1, t2] = await Promise.all([
      getValidAccessToken({
        store,
        realm: "user",
        sessionId,
        nowMs: now,
        refreshFn,
      }),
      getValidAccessToken({
        store,
        realm: "user",
        sessionId,
        nowMs: now,
        refreshFn,
      }),
    ]);

    expect(t1).toBe("renewed-token");
    expect(t2).toBe("renewed-token");
    expect(refreshFn).toHaveBeenCalledTimes(1);

    const saved = await readBffSession(store, "user", sessionId);
    expect(saved?.accessToken).toBe("renewed-token");
    expect(saved?.refreshToken).toBe("refresh-initial");
  });

  it("deletes session only on permanent invalid_grant errors and keeps it on transient failures", async () => {
    const store = createMemoryStore();
    const now = 1_700_000_000_000;
    const transientSessionId = await createBffSession(store, {
      realm: "admin",
      accessToken: "expired-token",
      refreshToken: "good-refresh",
      expiresAt: now - 1000,
      createdAt: now - 10_000,
    });

    const transientToken = await getValidAccessToken({
      store,
      realm: "admin",
      sessionId: transientSessionId,
      nowMs: now,
      refreshFn: async () => {
        throw new Error("ECONNRESET");
      },
    });
    expect(transientToken).toBeNull();
    expect(
      await readBffSession(store, "admin", transientSessionId),
    ).not.toBeNull();

    const sessionId = await createBffSession(store, {
      realm: "admin",
      accessToken: "expired-token",
      refreshToken: "bad-refresh",
      expiresAt: now - 1000,
      createdAt: now - 10_000,
    });

    const token = await getValidAccessToken({
      store,
      realm: "admin",
      sessionId,
      nowMs: now,
      refreshFn: async () => {
        throw Object.assign(new Error("refresh rejected"), {
          error: "invalid_grant",
        });
      },
    });

    expect(token).toBeNull();
    expect(await readBffSession(store, "admin", sessionId)).toBeNull();
  });
});

describe("enforceAuthRateLimit", () => {
  it("allows requests within limit and rejects with 429 afterwards", async () => {
    const store = createMemoryStore();
    const event = createFakeEvent({ method: "GET" });

    await expect(
      enforceAuthRateLimit(event, store, "test-login", 2, 60),
    ).resolves.toBeUndefined();
    await expect(
      enforceAuthRateLimit(event, store, "test-login", 2, 60),
    ).resolves.toBeUndefined();
    await expect(
      enforceAuthRateLimit(event, store, "test-login", 2, 60),
    ).rejects.toThrow(/Too many auth requests/);
  });
});

describe("isValidRfc8707Resource", () => {
  it("accepts absolute URIs without query or fragment and rejects others", () => {
    expect(isValidRfc8707Resource("https://billing.example.com/api")).toBe(
      true,
    );
    expect(isValidRfc8707Resource("http://localhost:3010/api")).toBe(true);
    expect(isValidRfc8707Resource("default")).toBe(false);
    expect(
      isValidRfc8707Resource("https://billing.example.com/api?foo=1"),
    ).toBe(false);
    expect(isValidRfc8707Resource("https://billing.example.com/api#frag")).toBe(
      false,
    );
  });
});
