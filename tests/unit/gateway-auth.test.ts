import { createServer, type Server } from "node:http";
import { createHash } from "node:crypto";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import {
  classifyGatewayToken,
  computeCrc32Hex,
  formatPrefixedApiKey,
  verifyPrefixedApiKeyFormat,
} from "../../packages/contracts/src/index.js";
import { BillingHttpError } from "../../packages/client/src/index.js";
import { InternalBillingClient } from "../../apps/gateway/src/internal-client.js";
import {
  WS_TICKET_TTL_SEC,
  WsTicketService,
  type WsTicketStore,
} from "../../apps/gateway/src/ws-ticket.js";
import { gatewayLoggerOptions } from "../../apps/gateway/src/logging.js";

process.env.DATABASE_URL ??=
  "postgresql://billing:billing@localhost:5433/billing";
process.env.REDIS_HOST ??= "localhost";
process.env.REDIS_PORT ??= "6380";
process.env.GATEWAY_PORT ??= "3011";

const { GatewayAuthService } = await import("../../apps/gateway/src/auth.js");

const PRODUCT_ID = "0193a000-0000-7000-8000-000000000001";
const ACCOUNT_ID = "0193a000-0000-7000-8000-000000000002";
const IDENTITY_ID = "0193a000-0000-7000-8000-000000000003";
const SECRET_A = "AbCdEfGhIjKlMnOpQrStUvWx";

function createInMemoryTicketStore(): WsTicketStore & {
  ttls: Map<string, number>;
} {
  const map = new Map<string, string>();
  const ttls = new Map<string, number>();
  return {
    ttls,
    async set(key, value, _mode, ttlSec) {
      map.set(key, value);
      ttls.set(key, ttlSec);
      return "OK";
    },
    async getdel(key) {
      const value = map.get(key) ?? null;
      map.delete(key);
      return value;
    },
  };
}

describe("API key prefix and CRC32 classification", () => {
  test("formats and verifies bill_prod_, bill_pat_, and bill_adm_ keys", () => {
    const prod = formatPrefixedApiKey("product", SECRET_A);
    const pat = formatPrefixedApiKey("pat", SECRET_A);
    const staff = formatPrefixedApiKey("staff", SECRET_A);

    expect(prod.startsWith("bill_prod_")).toBe(true);
    expect(pat.startsWith("bill_pat_")).toBe(true);
    expect(staff.startsWith("bill_adm_")).toBe(true);

    expect(verifyPrefixedApiKeyFormat(prod, "product")).toEqual({
      valid: true,
      kind: "product",
    });
    expect(verifyPrefixedApiKeyFormat(pat, "pat")).toEqual({
      valid: true,
      kind: "pat",
    });
    expect(verifyPrefixedApiKeyFormat(staff, "staff")).toEqual({
      valid: true,
      kind: "staff",
    });
    expect(verifyPrefixedApiKeyFormat(pat, "product")).toEqual({
      valid: false,
    });

    // Tampered checksum
    const tampered = `${pat.slice(0, -1)}${pat.endsWith("0") ? "1" : "0"}`;
    expect(verifyPrefixedApiKeyFormat(tampered, "pat")).toEqual({
      valid: false,
    });
    expect(computeCrc32Hex("bill_pat_test")).toMatch(/^[0-9a-f]{8}$/);
  });

  test("classifies gateway tokens deterministically", () => {
    const pat = formatPrefixedApiKey("pat", SECRET_A);
    const prod = formatPrefixedApiKey("product", SECRET_A);
    const staff = formatPrefixedApiKey("staff", SECRET_A);

    expect(classifyGatewayToken("aaa.bbb.ccc")).toBe("jwt");
    expect(classifyGatewayToken(pat)).toBe("pat");
    expect(classifyGatewayToken(prod)).toBe("product");
    expect(classifyGatewayToken(staff)).toBe("invalid");
    expect(classifyGatewayToken("bill_pat_badchecksum00000000")).toBe(
      "invalid",
    );
    expect(classifyGatewayToken("bill_prod_badchecksum00000000")).toBe(
      "invalid",
    );
    expect(classifyGatewayToken("bill_unknown_1234567890123456")).toBe(
      "invalid",
    );
    expect(classifyGatewayToken("legacy-s2s-product-key")).toBe("product");
    expect(classifyGatewayToken("a b")).toBe("invalid");
  });
});

describe("GatewayAuthService", () => {
  const origEnv = { ...process.env };
  let jwksServer: Server | undefined;
  let jwksUrl = "";
  let issuer = "";
  let privateKey: CryptoKey;

  beforeAll(async () => {
    const pair = await generateKeyPair("RS256");
    privateKey = pair.privateKey;
    const publicJwk = await exportJWK(pair.publicKey);
    publicJwk.kid = "test-kid";
    publicJwk.alg = "RS256";
    publicJwk.use = "sig";

    jwksServer = createServer((req, res) => {
      if (req.url === "/jwks") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ keys: [publicJwk] }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) =>
      jwksServer!.listen(0, "127.0.0.1", resolve),
    );
    const addr = jwksServer.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    issuer = `http://127.0.0.1:${port}`;
    jwksUrl = `${issuer}/jwks`;
  });

  afterAll(async () => {
    if (jwksServer) {
      await new Promise<void>((resolve) => jwksServer!.close(() => resolve()));
    }
    process.env = { ...origEnv };
  });

  beforeEach(() => {
    process.env.USER_OIDC_ISSUER = issuer;
    process.env.USER_OIDC_AUDIENCE = "billing-api";
    process.env.USER_OIDC_JWKS_URL = jwksUrl;
    process.env.OIDC_PRODUCT_CLIENTS = "tyco-desktop:tyco";
  });

  test("Mode A: authenticates valid User JWT, rejects expired/unknown client/suspended", async () => {
    let resolveCount = 0;
    let status: "active" | "suspended" | "deleted" = "active";
    const auth = new GatewayAuthService({
      resolveIdentity: async () => {
        resolveCount += 1;
        return {
          identityId: IDENTITY_ID,
          accountId: ACCOUNT_ID,
          status,
          emailVerified: true,
        };
      },
      resolvePat: async () => {
        throw new Error("should not be called");
      },
      resolveProductApiKey: async () => {
        throw new Error("should not be called");
      },
      productByCode: async (code) => ({
        productId: PRODUCT_ID,
        code,
        name: "TyCo",
        status: "active",
      }),
    });

    const validJwt = await new SignJWT({ azp: "tyco-desktop" })
      .setProtectedHeader({ alg: "RS256", kid: "test-kid" })
      .setIssuer(issuer)
      .setAudience("billing-api")
      .setSubject("user-1")
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(privateKey);

    const ctx1 = await auth.authenticate(validJwt);
    const ctx2 = await auth.authenticate(validJwt);
    expect(ctx1).toEqual({
      mode: "user_jwt",
      productId: PRODUCT_ID,
      productCode: "tyco",
      accountId: ACCOUNT_ID,
      actorId: IDENTITY_ID,
      principalKey: `jwt:${IDENTITY_ID}`,
    });
    expect(ctx2).toEqual(ctx1);
    expect(resolveCount).toBe(1);

    // Expired JWT
    const expiredJwt = await new SignJWT({ azp: "tyco-desktop" })
      .setProtectedHeader({ alg: "RS256", kid: "test-kid" })
      .setIssuer(issuer)
      .setAudience("billing-api")
      .setSubject("user-1")
      .setIssuedAt(Math.floor(Date.now() / 1000) - 3600)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
      .sign(privateKey);
    await expect(auth.authenticate(expiredJwt)).rejects.toMatchObject({
      response: { code: "INVALID_TOKEN" },
    });

    // Unknown client_id
    const unknownClientJwt = await new SignJWT({ azp: "other-app" })
      .setProtectedHeader({ alg: "RS256", kid: "test-kid" })
      .setIssuer(issuer)
      .setAudience("billing-api")
      .setSubject("user-2")
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(privateKey);
    await expect(auth.authenticate(unknownClientJwt)).rejects.toMatchObject({
      response: { code: "UNKNOWN_OIDC_CLIENT" },
    });

    // Suspended account
    status = "suspended";
    const suspendedJwt = await new SignJWT({ azp: "tyco-desktop" })
      .setProtectedHeader({ alg: "RS256", kid: "test-kid" })
      .setIssuer(issuer)
      .setAudience("billing-api")
      .setSubject("user-suspended")
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(privateKey);
    await expect(auth.authenticate(suspendedJwt)).rejects.toMatchObject({
      response: { code: "ACCOUNT_SUSPENDED" },
    });
  });

  test("rejects unverified User JWT with EMAIL_NOT_VERIFIED and retries after verification", async () => {
    let emailVerified = false;
    const auth = new GatewayAuthService({
      resolveIdentity: async () => ({
        identityId: IDENTITY_ID,
        accountId: ACCOUNT_ID,
        status: "active" as const,
        emailVerified,
      }),
      resolvePat: async () => {
        throw new Error("unexpected");
      },
      resolveProductApiKey: async () => {
        throw new Error("unexpected");
      },
      productByCode: async (code: string) => ({
        productId: PRODUCT_ID,
        code,
        name: "TyCo",
        status: "active",
      }),
    });
    const jwt = await new SignJWT({ azp: "tyco-desktop" })
      .setProtectedHeader({ alg: "RS256", kid: "test-kid" })
      .setIssuer(issuer)
      .setAudience("billing-api")
      .setSubject("unverified-sub")
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(privateKey);

    await expect(auth.authenticate(jwt)).rejects.toMatchObject({
      response: { code: "EMAIL_NOT_VERIFIED" },
    });

    emailVerified = true;
    const ctx = await auth.authenticate(jwt);
    expect(ctx.mode).toBe("user_jwt");
    expect(ctx.accountId).toBe(ACCOUNT_ID);
  });

  test("Mode B: authenticates bound and cross-product PAT and enforces scope", async () => {
    const boundPat = formatPrefixedApiKey("pat", "BoundSecret1234567890");
    const crossPat = formatPrefixedApiKey("pat", "CrossSecret1234567890");
    const noScopePat = formatPrefixedApiKey("pat", "NoScopeSecret12345678");

    const auth = new GatewayAuthService({
      resolveIdentity: async () => {
        throw new Error("should not be called");
      },
      resolvePat: async (key) => {
        if (key === boundPat) {
          return {
            keyId: "pat-1",
            accountId: ACCOUNT_ID,
            identityId: IDENTITY_ID,
            status: "active",
            productId: PRODUCT_ID,
            productCode: "tyco",
            scopes: ["ai:invoke"],
          };
        }
        if (key === crossPat) {
          return {
            keyId: "pat-2",
            accountId: ACCOUNT_ID,
            identityId: IDENTITY_ID,
            status: "active",
            allowedProductCodes: ["tyco"],
            scopes: ["ai:invoke"],
          };
        }
        if (key === noScopePat) {
          return {
            keyId: "pat-3",
            accountId: ACCOUNT_ID,
            identityId: IDENTITY_ID,
            status: "active",
            productId: PRODUCT_ID,
            productCode: "tyco",
            scopes: ["wallet:read"],
          };
        }
        throw new BillingHttpError(401, "INVALID_API_KEY");
      },
      resolveProductApiKey: async () => {
        throw new Error("should not be called");
      },
      productByCode: async (code) => ({
        productId: PRODUCT_ID,
        code,
        name: "TyCo",
        status: "active",
      }),
    });

    // Bound PAT
    const boundCtx = await auth.authenticate(boundPat);
    expect(boundCtx).toEqual({
      mode: "pat",
      productId: PRODUCT_ID,
      productCode: "tyco",
      accountId: ACCOUNT_ID,
      actorId: IDENTITY_ID,
      principalKey: "pat:pat-1",
    });

    // Cross-product PAT requires allowed product header
    await expect(auth.authenticate(crossPat)).rejects.toMatchObject({
      response: { code: "PRODUCT_NOT_ALLOWED" },
    });
    const crossCtx = await auth.authenticate(crossPat, {
      productCodeHeader: "tyco",
    });
    expect(crossCtx.productId).toBe(PRODUCT_ID);

    // Missing ai:invoke scope
    await expect(auth.authenticate(noScopePat)).rejects.toMatchObject({
      response: { code: "INSUFFICIENT_SCOPE" },
    });

    // Bad CRC32 fails without calling resolvePat
    await expect(
      auth.authenticate("bill_pat_AbCdEfGhIjKlMnOpQrStUvWx00000000"),
    ).rejects.toMatchObject({ response: { code: "INVALID_API_KEY" } });
  });

  test("Mode C: caches S2S ProductApiKey and invalidates via Pub/Sub message", async () => {
    let calls = 0;
    const prodKey = formatPrefixedApiKey("product", "ProdSecret123456789012");
    const auth = new GatewayAuthService({
      resolveIdentity: async () => {
        throw new Error("should not be called");
      },
      resolvePat: async () => {
        throw new Error("should not be called");
      },
      resolveProductApiKey: async () => {
        calls += 1;
        return {
          productId: PRODUCT_ID,
          productCode: "bloggerdog",
          scopes: ["holds:write"],
        };
      },
      productByCode: async (code) => ({
        productId: PRODUCT_ID,
        code,
        name: "BloggerDog",
        status: "active",
      }),
    });

    const ctx1 = await auth.authenticate(prodKey);
    const ctx2 = await auth.authenticate(prodKey);
    expect(ctx1.mode).toBe("s2s");
    expect(ctx1.accountId).toBeUndefined();
    expect(ctx2.productId).toBe(PRODUCT_ID);
    expect(calls).toBe(1);

    const keyHash = createHash("sha256").update(prodKey).digest("hex");
    auth.handleInvalidationMessage(
      JSON.stringify({ scope: "product_api_key", keyHash }),
    );
    await auth.authenticate(prodKey);
    expect(calls).toBe(2);
  });
});

describe("InternalBillingClient key rotation", () => {
  test("falls back from current key to previous key on INTERNAL_AUTH_REQUIRED", async () => {
    const seenAuth: string[] = [];
    const server = createServer((req, res) => {
      seenAuth.push(req.headers.authorization ?? "");
      if (req.headers.authorization === "Bearer prev-key") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            productId: PRODUCT_ID,
            code: "tyco",
            name: "TyCo",
            status: "active",
          }),
        );
        return;
      }
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ code: "INTERNAL_AUTH_REQUIRED" }));
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;

    try {
      const client = new InternalBillingClient(`http://127.0.0.1:${port}`, [
        "new-key",
        "prev-key",
      ]);
      const product = await client.productByCode("tyco");
      expect(product.productId).toBe(PRODUCT_ID);
      expect(seenAuth).toEqual(["Bearer new-key", "Bearer prev-key"]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe("WsTicketService and gateway log redaction", () => {
  test("issues 256-bit one-time tickets with 30s TTL and enforces channel match", async () => {
    const store = createInMemoryTicketStore();
    const tickets = new WsTicketService(store);
    const authCtx = {
      mode: "user_jwt" as const,
      productId: PRODUCT_ID,
      productCode: "tyco",
      accountId: ACCOUNT_ID,
      actorId: IDENTITY_ID,
      principalKey: `jwt:${IDENTITY_ID}`,
    };

    const issued = await tickets.issue(authCtx, ACCOUNT_ID, "stt");
    expect(issued.expiresInSec).toBe(WS_TICKET_TTL_SEC);
    expect(Buffer.from(issued.ticket, "base64url").byteLength).toBe(32);
    expect(store.ttls.get(`gateway:ws-ticket:${issued.ticket}`)).toBe(30);

    // Wrong channel rejects (and consumes the one-time ticket via GETDEL)
    await expect(tickets.consume(issued.ticket, "live")).rejects.toMatchObject({
      response: { code: "INVALID_WS_TICKET_CHANNEL" },
    });

    // Reuse rejected
    await expect(tickets.consume(issued.ticket, "stt")).rejects.toMatchObject({
      response: { code: "INVALID_WS_TICKET" },
    });

    // Valid consume once
    const issued2 = await tickets.issue(authCtx, ACCOUNT_ID, "live");
    const consumed = await tickets.consume(issued2.ticket, "live");
    expect(consumed).toEqual({
      mode: "ws_ticket",
      productId: PRODUCT_ID,
      productCode: "tyco",
      accountId: ACCOUNT_ID,
      actorId: IDENTITY_ID,
      principalKey: `ticket:${ACCOUNT_ID}`,
    });
    await expect(tickets.consume(issued2.ticket, "live")).rejects.toMatchObject(
      {
        response: { code: "INVALID_WS_TICKET" },
      },
    );
  });

  test("gatewayLoggerOptions strips query string from logged req.url", () => {
    const serialized = gatewayLoggerOptions.serializers.req({
      id: "req-1",
      method: "GET",
      url: "/api/v1/stt/deepgram/v1/listen?ticket=secret-ticket&model=nova-3",
    });
    expect(serialized).toEqual({
      id: "req-1",
      method: "GET",
      url: "/api/v1/stt/deepgram/v1/listen",
    });
    expect(gatewayLoggerOptions.redact.paths).toContain("*.ticket");
    expect(gatewayLoggerOptions.redact.paths).toContain(
      "req.headers['x-api-key']",
    );
  });

  test("rate limit hook registered before @fastify/rate-limit enforces 429 on /api/v1/ws-ticket", async () => {
    const { createRequire } = await import("node:module");
    const req = createRequire(
      new URL("../../apps/gateway/package.json", import.meta.url),
    );
    const Fastify = req("fastify") as (opts?: unknown) => {
      addHook: (
        name: "onRoute",
        handler: (routeOptions: {
          url: string;
          config?: Record<string, unknown>;
        }) => void,
      ) => void;
      register: (plugin: unknown, opts: unknown) => Promise<void>;
      post: (
        url: string,
        handler: () => Promise<Record<string, unknown>>,
      ) => void;
      ready: () => Promise<void>;
      inject: (opts: { method: string; url: string }) => Promise<{
        statusCode: number;
        json: () => unknown;
      }>;
      close: () => Promise<void>;
    };
    const rateLimit = req("@fastify/rate-limit") as unknown;
    const app = Fastify();
    app.addHook("onRoute", (routeOptions) => {
      if (routeOptions.url === "/api/v1/ws-ticket") {
        routeOptions.config = {
          ...routeOptions.config,
          rateLimit: { max: 1, timeWindow: 60_000 },
        };
      }
    });
    await app.register(rateLimit, {
      global: false,
      errorResponseBuilder: () => ({ statusCode: 429, code: "RATE_LIMITED" }),
    });
    app.post("/api/v1/ws-ticket", async () => ({ ticket: "ok" }));
    await app.ready();
    try {
      const first = await app.inject({
        method: "POST",
        url: "/api/v1/ws-ticket",
      });
      const second = await app.inject({
        method: "POST",
        url: "/api/v1/ws-ticket",
      });
      expect(first.statusCode).toBe(200);
      expect(second.statusCode).toBe(429);
      expect(second.json()).toEqual({ statusCode: 429, code: "RATE_LIMITED" });
    } finally {
      await app.close();
    }
  });
});
