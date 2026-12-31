import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { generateKeyPair, exportJWK, SignJWT } from "jose";
import { formatPrefixedApiKey } from "../../packages/contracts/src/index.js";
import {
  OidcJwtVerifier,
  parseOidcProductClients,
} from "../../apps/api/src/oidc.js";
import { IdentityResolverService } from "../../apps/api/src/identity-resolver.js";
import { MeController } from "../../apps/api/src/me-controller.js";
import { InternalServiceAuth } from "../../apps/api/src/internal-auth.js";
import { InternalController } from "../../apps/api/src/internal-controller.js";
import type { Database } from "../../apps/api/src/database.js";
import type { WalletService } from "../../apps/api/src/wallet.js";

async function startOidcStubServer() {
  const rs = await generateKeyPair("RS256");
  const rsOther = await generateKeyPair("RS256");
  const es = await generateKeyPair("ES256");
  const rsJwk = {
    ...(await exportJWK(rs.publicKey)),
    kid: "rs-1",
    alg: "RS256",
  };
  const esJwk = {
    ...(await exportJWK(es.publicKey)),
    kid: "es-1",
    alg: "ES256",
  };

  let issuer = "";
  let userinfoStatus = 200;
  let userinfoBody: Record<string, unknown> = {
    email: "userinfo@example.com",
    email_verified: true,
    name: "User Info Name",
  };
  let userinfoHits = 0;

  const server = createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0];
    res.setHeader("Content-Type", "application/json");
    if (path === "/jwks") {
      res.end(JSON.stringify({ keys: [rsJwk, esJwk] }));
      return;
    }
    if (path === "/.well-known/openid-configuration") {
      res.end(
        JSON.stringify({
          issuer,
          jwks_uri: `${issuer}/jwks`,
          userinfo_endpoint: `${issuer}/userinfo`,
        }),
      );
      return;
    }
    if (path === "/userinfo") {
      userinfoHits += 1;
      res.statusCode = userinfoStatus;
      res.end(JSON.stringify(userinfoBody));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: "not_found" }));
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Missing stub server address");
  }
  issuer = `http://127.0.0.1:${address.port}`;

  return {
    issuer,
    jwksUrl: `${issuer}/jwks`,
    userinfoUrl: `${issuer}/userinfo`,
    rsPrivate: rs.privateKey,
    rsOtherPrivate: rsOther.privateKey,
    esPrivate: es.privateKey,
    getUserinfoHits: () => userinfoHits,
    setUserinfoStatus: (status: number) => {
      userinfoStatus = status;
    },
    setUserinfoBody: (body: Record<string, unknown>) => {
      userinfoBody = body;
    },
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  };
}

describe("OidcJwtVerifier", () => {
  test("verifies RS256 and ES256 tokens and rejects expired, forged, wrong iss/aud, and HS256 tokens", async () => {
    const stub = await startOidcStubServer();
    try {
      const verifier = new OidcJwtVerifier();
      const cfg = {
        issuer: stub.issuer,
        audience: "billing-user-api",
        jwksUrl: stub.jwksUrl,
      };

      const validRs = await new SignJWT({
        azp: "tyco-desktop",
        email: "alice@example.com",
        email_verified: true,
        name: "Alice",
      })
        .setProtectedHeader({ alg: "RS256", kid: "rs-1" })
        .setIssuer(stub.issuer)
        .setAudience("billing-user-api")
        .setSubject("sub-alice")
        .setExpirationTime("5m")
        .sign(stub.rsPrivate);

      const rsClaims = await verifier.verify(validRs, cfg);
      expect(rsClaims.subject).toBe("sub-alice");
      expect(rsClaims.clientId).toBe("tyco-desktop");
      expect(rsClaims.email).toBe("alice@example.com");
      expect(rsClaims.emailVerified).toBe(true);
      expect(rsClaims.name).toBe("Alice");

      const validEs = await new SignJWT({ client_id: "fastcat-web" })
        .setProtectedHeader({ alg: "ES256", kid: "es-1" })
        .setIssuer(stub.issuer)
        .setAudience("billing-user-api")
        .setSubject("sub-bob")
        .setExpirationTime("5m")
        .sign(stub.esPrivate);

      const esClaims = await verifier.verify(validEs, cfg);
      expect(esClaims.subject).toBe("sub-bob");
      expect(esClaims.clientId).toBe("fastcat-web");

      const expired = await new SignJWT({})
        .setProtectedHeader({ alg: "RS256", kid: "rs-1" })
        .setIssuer(stub.issuer)
        .setAudience("billing-user-api")
        .setSubject("sub-alice")
        .setIssuedAt(Math.floor(Date.now() / 1000) - 600)
        .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
        .sign(stub.rsPrivate);
      await expect(verifier.verify(expired, cfg)).rejects.toThrow();

      const forged = await new SignJWT({})
        .setProtectedHeader({ alg: "RS256", kid: "rs-1" })
        .setIssuer(stub.issuer)
        .setAudience("billing-user-api")
        .setSubject("sub-alice")
        .setExpirationTime("5m")
        .sign(stub.rsOtherPrivate);
      await expect(verifier.verify(forged, cfg)).rejects.toThrow();

      const wrongIss = await new SignJWT({})
        .setProtectedHeader({ alg: "RS256", kid: "rs-1" })
        .setIssuer("https://evil.example")
        .setAudience("billing-user-api")
        .setSubject("sub-alice")
        .setExpirationTime("5m")
        .sign(stub.rsPrivate);
      await expect(verifier.verify(wrongIss, cfg)).rejects.toThrow();

      const wrongAud = await new SignJWT({})
        .setProtectedHeader({ alg: "RS256", kid: "rs-1" })
        .setIssuer(stub.issuer)
        .setAudience("other-api")
        .setSubject("sub-alice")
        .setExpirationTime("5m")
        .sign(stub.rsPrivate);
      await expect(verifier.verify(wrongAud, cfg)).rejects.toThrow();

      const hs256 = await new SignJWT({})
        .setProtectedHeader({ alg: "HS256" })
        .setIssuer(stub.issuer)
        .setAudience("billing-user-api")
        .setSubject("sub-alice")
        .setExpirationTime("5m")
        .sign(new TextEncoder().encode("super-secret-symmetric-key-123456"));
      await expect(verifier.verify(hs256, cfg)).rejects.toThrow();
    } finally {
      await stub.close();
    }
  });

  test("fetches userinfo via explicit URL and discovery, and returns null on error", async () => {
    const stub = await startOidcStubServer();
    try {
      const verifier = new OidcJwtVerifier();
      const explicitInfo = await verifier.fetchUserInfo("tok", {
        issuer: stub.issuer,
        audience: "billing-user-api",
        jwksUrl: stub.jwksUrl,
        userinfoUrl: stub.userinfoUrl,
      });
      expect(explicitInfo).toEqual({
        email: "userinfo@example.com",
        emailVerified: true,
        name: "User Info Name",
      });

      const discoveredInfo = await verifier.fetchUserInfo("tok", {
        issuer: stub.issuer,
        audience: "billing-user-api",
        jwksUrl: stub.jwksUrl,
      });
      expect(discoveredInfo).toEqual({
        email: "userinfo@example.com",
        emailVerified: true,
        name: "User Info Name",
      });

      stub.setUserinfoStatus(500);
      const failed = await verifier.fetchUserInfo("tok", {
        issuer: stub.issuer,
        audience: "billing-user-api",
        jwksUrl: stub.jwksUrl,
        userinfoUrl: stub.userinfoUrl,
      });
      expect(failed).toBeNull();
    } finally {
      await stub.close();
    }
  });

  test("parses OIDC_PRODUCT_CLIENTS in comma-separated and JSON formats", () => {
    expect(
      Object.fromEntries(
        parseOidcProductClients("tyco-app:tyco, fastcat-app:fastcat"),
      ),
    ).toEqual({ "tyco-app": "tyco", "fastcat-app": "fastcat" });
    expect(
      Object.fromEntries(
        parseOidcProductClients('{"tyco-app":"tyco","web":"fastcat"}'),
      ),
    ).toEqual({ "tyco-app": "tyco", web: "fastcat" });
    expect(parseOidcProductClients("invalid-json{").size).toBe(0);
  });
});

describe("IdentityResolverService", () => {
  test("lazily creates Identity, IdentityBinding, BillingAccount, and triggers default PlanGrant", async () => {
    const bindings = new Map<
      string,
      {
        id: string;
        identityId: string;
        issuer: string | null;
        subject: string | null;
        deletedAt: Date | null;
      }
    >();
    const identities = new Map<
      string,
      { id: string; displayName: string | null; deletedAt: Date | null }
    >();
    const accounts = new Map<
      string,
      {
        id: string;
        ownerIdentityId: string;
        personalOwnerId: string;
        email: string | null;
        emailVerifiedAt: Date | null;
        status: "active" | "suspended" | "deleted";
      }
    >();
    const defaultGrantCalls: Array<{ accountId: string; productId: string }> =
      [];

    const makeBindingResult = (key: string) => {
      const b = bindings.get(key);
      if (!b) return null;
      const identity = identities.get(b.identityId)!;
      const personalAccount =
        [...accounts.values()].find(
          (a) => a.personalOwnerId === b.identityId,
        ) ?? null;
      return { ...b, identity: { ...identity, personalAccount } };
    };

    const db = {
      identityBinding: {
        findUnique: async ({
          where,
        }: {
          where: { issuer_subject: { issuer: string; subject: string } };
        }) =>
          makeBindingResult(
            `${where.issuer_subject.issuer}|${where.issuer_subject.subject}`,
          ),
        create: async ({
          data,
        }: {
          data: { identityId: string; issuer: string; subject: string };
        }) => {
          const row = { id: "binding-1", ...data, deletedAt: null };
          bindings.set(`${data.issuer}|${data.subject}`, row);
          return row;
        },
        update: async ({
          where,
          data,
        }: {
          where: { id: string };
          data: { issuer: string | null; subject: string | null };
        }) => {
          for (const [k, v] of bindings.entries()) {
            if (v.id === where.id) {
              bindings.delete(k);
              v.issuer = data.issuer;
              v.subject = data.subject;
            }
          }
        },
      },
      identity: {
        create: async ({ data }: { data: { displayName: string | null } }) => {
          const row = {
            id: "019a85e0-1111-7111-8111-000000000001",
            displayName: data.displayName,
            deletedAt: null,
          };
          identities.set(row.id, row);
          return row;
        },
      },
      billingAccount: {
        create: async ({
          data,
        }: {
          data: {
            ownerIdentityId: string;
            personalOwnerId: string;
            email: string | null;
            emailVerifiedAt: Date | null;
          };
        }) => {
          const row = {
            id: "019a85e0-2222-7222-8222-000000000002",
            ownerIdentityId: data.ownerIdentityId,
            personalOwnerId: data.personalOwnerId,
            email: data.email,
            emailVerifiedAt: data.emailVerifiedAt,
            status: "active" as const,
          };
          accounts.set(row.id, row);
          return row;
        },
        update: async ({
          where,
          data,
        }: {
          where: { id: string };
          data: { email?: string | null; emailVerifiedAt?: Date | null };
        }) => {
          const acc = accounts.get(where.id)!;
          if (data.email !== undefined) acc.email = data.email;
          if (data.emailVerifiedAt !== undefined)
            acc.emailVerifiedAt = data.emailVerifiedAt;
          return acc;
        },
      },
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(db),
    } as unknown as Database;

    const wallets = {
      ensureDefaultPlanGrant: async (
        _tx: unknown,
        accountId: string,
        productId: string,
      ) => {
        defaultGrantCalls.push({ accountId, productId });
      },
      ensureDefaultPlanGrantForAccount: async (
        accountId: string,
        productId: string,
      ) => {
        defaultGrantCalls.push({ accountId, productId });
      },
    } as unknown as WalletService;

    const resolver = new IdentityResolverService(db, undefined, wallets);
    const created = await resolver.resolveOrCreate({
      issuer: "https://idp.example",
      subject: "user-1",
      email: "user1@example.com",
      emailVerified: true,
      displayName: "User One",
      productId: "019a85e0-3333-7333-8333-000000000003",
    });

    expect(created.created).toBe(true);
    expect(created.email).toBe("user1@example.com");
    expect(created.emailVerifiedAt).toBeInstanceOf(Date);
    expect(defaultGrantCalls).toEqual([
      {
        accountId: created.accountId,
        productId: "019a85e0-3333-7333-8333-000000000003",
      },
    ]);

    const second = await resolver.resolveOrCreate({
      issuer: "https://idp.example",
      subject: "user-1",
      productId: "019a85e0-3333-7333-8333-000000000003",
    });
    expect(second.created).toBe(false);
    expect(second.accountId).toBe(created.accountId);
  });

  test("handles P2002 race condition and blocks suspended/deleted accounts", async () => {
    let findCalls = 0;
    let status: "active" | "suspended" | "deleted" = "active";
    const db = {
      identityBinding: {
        findUnique: async () => {
          findCalls += 1;
          if (findCalls <= 1) return null;
          return {
            id: "binding-1",
            identityId: "id-1",
            deletedAt: null,
            identity: {
              id: "id-1",
              deletedAt: null,
              personalAccount: {
                id: "acc-1",
                status,
                email: "raced@example.com",
                emailVerifiedAt: new Date(),
              },
            },
          };
        },
      },
      $transaction: async () => {
        const err = Object.assign(new Error("Unique constraint failed"), {
          code: "P2002",
        });
        throw err;
      },
    } as unknown as Database;

    const resolver = new IdentityResolverService(db);
    const raced = await resolver.resolveOrCreate({
      issuer: "https://idp.example",
      subject: "user-race",
    });
    expect(raced.created).toBe(false);
    expect(raced.accountId).toBe("acc-1");

    status = "suspended";
    await expect(
      resolver.resolveOrCreate({
        issuer: "https://idp.example",
        subject: "user-race",
      }),
    ).rejects.toMatchObject({ response: { code: "ACCOUNT_SUSPENDED" } });

    status = "deleted";
    await expect(
      resolver.resolveOrCreate({
        issuer: "https://idp.example",
        subject: "user-race",
      }),
    ).rejects.toMatchObject({ response: { code: "ACCOUNT_DELETED" } });
  });

  test("falls back to UserInfo endpoint to populate email_verified when missing from access token", async () => {
    const stub = await startOidcStubServer();
    try {
      const account = {
        id: "acc-userinfo",
        status: "active" as const,
        email: null as string | null,
        emailVerifiedAt: null as Date | null,
      };
      const db = {
        identityBinding: {
          findUnique: async () => ({
            id: "b-1",
            identityId: "id-1",
            deletedAt: null,
            identity: {
              id: "id-1",
              deletedAt: null,
              personalAccount: account,
            },
          }),
        },
        billingAccount: {
          update: async ({
            data,
          }: {
            data: { email?: string | null; emailVerifiedAt?: Date | null };
          }) => {
            if (data.email !== undefined) account.email = data.email;
            if (data.emailVerifiedAt !== undefined)
              account.emailVerifiedAt = data.emailVerifiedAt;
            return account;
          },
        },
      } as unknown as Database;

      const resolver = new IdentityResolverService(db, new OidcJwtVerifier());
      const resolved = await resolver.resolveOrCreate({
        issuer: stub.issuer,
        subject: "sub-userinfo",
        accessToken: "mock-access-token",
        oidcConfig: {
          issuer: stub.issuer,
          audience: "billing-user-api",
          jwksUrl: stub.jwksUrl,
          userinfoUrl: stub.userinfoUrl,
        },
      });
      expect(stub.getUserinfoHits()).toBe(1);
      expect(resolved.email).toBe("userinfo@example.com");
      expect(resolved.emailVerifiedAt).toBeInstanceOf(Date);
    } finally {
      await stub.close();
    }
  });
});

describe("MeController (/api/v1/me) with Bearer JWT", () => {
  test("authenticates via Bearer JWT even in production, allows suspended on GET /me, and blocks suspended mutations and deleted accounts", async () => {
    const stub = await startOidcStubServer();
    const prev = { ...process.env };
    try {
      process.env.NODE_ENV = "production";
      process.env.DEV_ACCOUNT_ENABLED = "false";
      process.env.USER_OIDC_ISSUER = stub.issuer;
      process.env.USER_OIDC_AUDIENCE = "billing-user-api";
      process.env.USER_OIDC_JWKS_URL = stub.jwksUrl;
      process.env.USER_OIDC_USERINFO_URL = stub.userinfoUrl;
      process.env.OIDC_PRODUCT_CLIENTS = "tyco-desktop:tyco";

      const productId = "019a85e0-1111-7111-8111-111111111111";
      const accountId = "019a85e0-2222-7222-8222-222222222222";
      let accountStatus: "active" | "suspended" | "deleted" = "active";

      const db = {
        product: {
          findUnique: async ({ where }: { where: { code?: string } }) =>
            where.code === "tyco" ? { id: productId, status: "active" } : null,
        },
        billingAccount: {
          findUnique: async () => ({
            id: accountId,
            email: "jwt@example.com",
            country: "US",
            locale: "en-US",
            status: accountStatus,
            owner: { displayName: "JWT User" },
            wallets: [],
          }),
        },
        subscription: { findMany: async () => [] },
        planGrant: { findMany: async () => [] },
      } as unknown as Database;

      const resolver = {
        resolveOrCreate: async (input: { requireActive?: boolean }) => {
          if (input.requireActive !== false && accountStatus === "suspended") {
            const { ForbiddenException } = await import("@nestjs/common");
            throw new ForbiddenException({ code: "ACCOUNT_SUSPENDED" });
          }
          if (input.requireActive !== false && accountStatus === "deleted") {
            const { ForbiddenException } = await import("@nestjs/common");
            throw new ForbiddenException({ code: "ACCOUNT_DELETED" });
          }
          return {
            identityId: "019a85e0-3333-7333-8333-333333333333",
            accountId,
            status: accountStatus,
            email: "jwt@example.com",
            emailVerifiedAt: new Date(),
            created: false,
          };
        },
      } as unknown as IdentityResolverService;

      const controller = new MeController(
        db,
        {} as WalletService,
        undefined,
        new OidcJwtVerifier(),
        resolver,
      );

      // Missing auth in production -> 401
      await expect(controller.account()).rejects.toMatchObject({
        response: { code: "AUTH_REQUIRED" },
      });

      // Invalid token -> 401
      await expect(
        controller.account("Bearer not-a-valid-jwt"),
      ).rejects.toMatchObject({ response: { code: "INVALID_TOKEN" } });

      // Valid JWT -> 200
      const token = await new SignJWT({
        azp: "tyco-desktop",
        email: "jwt@example.com",
        email_verified: true,
      })
        .setProtectedHeader({ alg: "RS256", kid: "rs-1" })
        .setIssuer(stub.issuer)
        .setAudience("billing-user-api")
        .setSubject("sub-jwt")
        .setExpirationTime("5m")
        .sign(stub.rsPrivate);

      const res = await controller.account(`Bearer ${token}`);
      expect(res.accountId).toBe(accountId);
      expect(res.productId).toBe(productId);
      expect(res.email).toBe("jwt@example.com");

      // Suspended account -> GET /me returns 200 with status: "suspended"
      accountStatus = "suspended";
      const suspendedRes = await controller.account(`Bearer ${token}`);
      expect(suspendedRes.status).toBe("suspended");

      // Suspended account -> mutations still return 403 ACCOUNT_SUSPENDED
      await expect(
        controller.updateProfile({ locale: "en-US" }, `Bearer ${token}`),
      ).rejects.toMatchObject({ response: { code: "ACCOUNT_SUSPENDED" } });

      // Deleted account -> GET /me returns 403 ACCOUNT_DELETED
      accountStatus = "deleted";
      await expect(controller.account(`Bearer ${token}`)).rejects.toMatchObject(
        { response: { code: "ACCOUNT_DELETED" } },
      );
    } finally {
      process.env = prev;
      await stub.close();
    }
  });
});

describe("InternalServiceAuth and InternalController", () => {
  test("supports key rotation (current,previous) and rejects missing/invalid keys", () => {
    const prev = process.env.GATEWAY_SERVICE_API_KEYS;
    try {
      const auth = new InternalServiceAuth();
      delete process.env.GATEWAY_SERVICE_API_KEYS;
      expect(() => auth.authorize("Bearer anything")).toThrow();

      process.env.GATEWAY_SERVICE_API_KEYS = "current-key, previous-key";
      expect(() => auth.authorize(undefined)).toThrow();
      expect(() => auth.authorize("Bearer wrong-key")).toThrow();
      expect(() => auth.authorize("Bearer current-key")).not.toThrow();
      expect(() => auth.authorize("Bearer previous-key")).not.toThrow();
    } finally {
      if (prev === undefined) delete process.env.GATEWAY_SERVICE_API_KEYS;
      else process.env.GATEWAY_SERVICE_API_KEYS = prev;
    }
  });

  test("resolves identity and product API key via internal endpoints", async () => {
    const prev = process.env.GATEWAY_SERVICE_API_KEYS;
    process.env.GATEWAY_SERVICE_API_KEYS = "gw-secret-key";
    try {
      const rawProductKey = formatPrefixedApiKey(
        "product",
        "TestProductSecretKey1234",
      );
      const keyHash = createHash("sha256").update(rawProductKey).digest("hex");

      const db = {
        product: {
          findUnique: async ({ where }: { where: { code?: string } }) =>
            where.code === "tyco"
              ? {
                  id: "019a85e0-1111-7111-8111-111111111111",
                  code: "tyco",
                  name: "TyCo",
                  status: "active",
                }
              : null,
        },
        productApiKey: {
          findUnique: async ({ where }: { where: { keyHash: string } }) =>
            where.keyHash === keyHash
              ? {
                  id: "key-1",
                  productId: "019a85e0-1111-7111-8111-111111111111",
                  status: "active",
                  revokedAt: null,
                  expiresAt: null,
                  lastUsedAt: new Date(),
                  scopes: ["holds:write", "catalog:read"],
                  product: { code: "tyco", status: "active" },
                }
              : null,
          updateMany: async () => ({ count: 1 }),
        },
      } as unknown as Database;

      const resolver = {
        resolveOrCreate: async () => ({
          identityId: "id-1",
          accountId: "acc-1",
          status: "active",
          email: "u@example.com",
          emailVerifiedAt: new Date(),
          created: false,
        }),
      } as unknown as IdentityResolverService;

      const controller = new InternalController(
        new InternalServiceAuth(),
        db,
        {} as WalletService,
        resolver,
      );

      await expect(
        controller.resolveIdentity(undefined, {
          issuer: "https://idp.example",
          subject: "sub-1",
        }),
      ).rejects.toMatchObject({ response: { code: "INTERNAL_AUTH_REQUIRED" } });

      const resolved = await controller.resolveIdentity(
        "Bearer gw-secret-key",
        {
          issuer: "https://idp.example",
          subject: "sub-1",
          productCode: "tyco",
        },
      );
      expect(resolved).toEqual({
        identityId: "id-1",
        accountId: "acc-1",
        status: "active",
        emailVerified: true,
      });

      const resolvedKey = await controller.resolveProductApiKey(
        "Bearer gw-secret-key",
        { apiKey: rawProductKey, requiredScopes: ["holds:write"] },
      );
      expect(resolvedKey).toEqual({
        productId: "019a85e0-1111-7111-8111-111111111111",
        productCode: "tyco",
        scopes: ["holds:write", "catalog:read"],
      });

      await expect(
        controller.resolveProductApiKey("Bearer gw-secret-key", {
          apiKey: rawProductKey,
          requiredScopes: ["byok:write"],
        }),
      ).rejects.toMatchObject({ response: { code: "INSUFFICIENT_SCOPE" } });
    } finally {
      if (prev === undefined) delete process.env.GATEWAY_SERVICE_API_KEYS;
      else process.env.GATEWAY_SERVICE_API_KEYS = prev;
    }
  });
});

describe("logging redaction", () => {
  test("redacts x-api-key header in logger config", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync("apps/api/src/logging.ts", "utf8");
    expect(source).toContain("req.headers['x-api-key']");
  });
});

describe("OIDC discovery caching and email verification enforcement", () => {
  test("does not permanently cache transient discovery HTTP failure", async () => {
    const prevFetch = globalThis.fetch;
    let discoveryCalls = 0;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/.well-known/openid-configuration")) {
        discoveryCalls += 1;
        if (discoveryCalls === 1) {
          return new Response("unavailable", { status: 503 });
        }
        return new Response(
          JSON.stringify({ userinfo_endpoint: "https://idp.example/userinfo" }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({ email: "ok@example.com", email_verified: true }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;
    try {
      const verifier = new OidcJwtVerifier();
      const cfg = {
        issuer: "https://idp-transient.example",
        audience: "billing-api",
        jwksUrl: "https://idp-transient.example/jwks",
      };
      expect(await verifier.fetchUserInfo("tok", cfg)).toBeNull();
      const recovered = await verifier.fetchUserInfo("tok", cfg);
      expect(recovered).toEqual({
        email: "ok@example.com",
        emailVerified: true,
      });
      expect(discoveryCalls).toBe(2);
    } finally {
      globalThis.fetch = prevFetch;
    }
  });

  test("grants default PlanGrant only after email is verified and clears verification on email change", async () => {
    let grantCalls = 0;
    const account = {
      id: "acc-1",
      ownerIdentityId: "id-1",
      personalOwnerId: "id-1",
      status: "active" as "active" | "suspended" | "deleted",
      email: "a@example.com" as string | null,
      emailVerifiedAt: null as Date | null,
    };
    const binding = {
      id: "bind-1",
      identityId: "id-1",
      issuer: "https://idp.example",
      subject: "sub-verify",
      deletedAt: null,
      identity: {
        id: "id-1",
        deletedAt: null,
        get personalAccount() {
          return account;
        },
      },
    };
    const db = {
      identityBinding: {
        findUnique: async () => binding,
      },
      billingAccount: {
        update: async (args: {
          data: { email?: string | null; emailVerifiedAt?: Date | null };
        }) => {
          if (args.data.email !== undefined) account.email = args.data.email;
          if (args.data.emailVerifiedAt !== undefined) {
            account.emailVerifiedAt = args.data.emailVerifiedAt;
          }
          return account;
        },
      },
    } as unknown as Database;
    const wallets = {
      ensureDefaultPlanGrantForAccount: async () => {
        grantCalls += 1;
      },
      ensureDefaultPlanGrant: async () => {
        grantCalls += 1;
      },
    } as unknown as WalletService;

    const resolver = new IdentityResolverService(
      db,
      new OidcJwtVerifier(),
      wallets,
    );

    // Unverified: no welcome grant
    await resolver.resolveOrCreate({
      issuer: "https://idp.example",
      subject: "sub-verify",
      email: "a@example.com",
      emailVerified: false,
      productId: "prod-1",
    });
    expect(grantCalls).toBe(0);
    expect(account.emailVerifiedAt).toBeNull();

    // Verified: sets emailVerifiedAt and triggers welcome grant
    await resolver.resolveOrCreate({
      issuer: "https://idp.example",
      subject: "sub-verify",
      email: "a@example.com",
      emailVerified: true,
      productId: "prod-1",
    });
    expect(grantCalls).toBe(1);
    expect(account.emailVerifiedAt).toBeInstanceOf(Date);

    // Email changed without verification: clears emailVerifiedAt and does not grant
    await resolver.resolveOrCreate({
      issuer: "https://idp.example",
      subject: "sub-verify",
      email: "b@example.com",
      productId: "prod-1",
    });
    expect(account.email).toBe("b@example.com");
    expect(account.emailVerifiedAt).toBeNull();
    expect(grantCalls).toBe(1);
  });

  test("verifyIdToken returns profile claims for matching sub and aud, null otherwise", async () => {
    const stub = await startOidcStubServer();
    try {
      const verifier = new OidcJwtVerifier();
      const cfg = {
        issuer: stub.issuer,
        audience: "billing-user-api",
        jwksUrl: stub.jwksUrl,
      };

      const validIdToken = await new SignJWT({
        email: "verified@example.com",
        email_verified: true,
        name: "Verified User",
      })
        .setProtectedHeader({ alg: "RS256", kid: "rs-1" })
        .setIssuer(stub.issuer)
        .setAudience("tyco-client-id")
        .setSubject("sub-123")
        .setExpirationTime("5m")
        .sign(stub.rsPrivate);

      await expect(
        verifier.verifyIdToken(validIdToken, cfg, {
          subject: "sub-123",
          clientId: "tyco-client-id",
        }),
      ).resolves.toEqual({
        email: "verified@example.com",
        emailVerified: true,
        name: "Verified User",
      });

      await expect(
        verifier.verifyIdToken(validIdToken, cfg, {
          subject: "other-sub",
          clientId: "tyco-client-id",
        }),
      ).resolves.toBeNull();

      await expect(
        verifier.verifyIdToken(validIdToken, cfg, {
          subject: "sub-123",
          clientId: "wrong-client-id",
        }),
      ).resolves.toBeNull();

      const forgedIdToken = await new SignJWT({
        email: "forged@example.com",
        email_verified: true,
      })
        .setProtectedHeader({ alg: "RS256", kid: "rs-1" })
        .setIssuer(stub.issuer)
        .setAudience("tyco-client-id")
        .setSubject("sub-123")
        .setExpirationTime("5m")
        .sign(stub.rsOtherPrivate);

      await expect(
        verifier.verifyIdToken(forgedIdToken, cfg, {
          subject: "sub-123",
          clientId: "tyco-client-id",
        }),
      ).resolves.toBeNull();
    } finally {
      await stub.close();
    }
  });

  test("MeController.account populates email, emailVerified and displayName from x-oidc-id-token", async () => {
    const stub = await startOidcStubServer();
    const prevEnv = {
      USER_OIDC_ISSUER: process.env.USER_OIDC_ISSUER,
      USER_OIDC_AUDIENCE: process.env.USER_OIDC_AUDIENCE,
      USER_OIDC_JWKS_URL: process.env.USER_OIDC_JWKS_URL,
      USER_OIDC_USERINFO_URL: process.env.USER_OIDC_USERINFO_URL,
    };
    process.env.USER_OIDC_ISSUER = stub.issuer;
    process.env.USER_OIDC_AUDIENCE = "billing-user-api";
    process.env.USER_OIDC_JWKS_URL = stub.jwksUrl;
    process.env.USER_OIDC_USERINFO_URL = stub.userinfoUrl;
    stub.setUserinfoStatus(401);

    try {
      const accessToken = await new SignJWT({ azp: "tyco-client-id" })
        .setProtectedHeader({ alg: "RS256", kid: "rs-1" })
        .setIssuer(stub.issuer)
        .setAudience("billing-user-api")
        .setSubject("sub-logto")
        .setExpirationTime("5m")
        .sign(stub.rsPrivate);

      const idToken = await new SignJWT({
        email: "logto@example.com",
        email_verified: true,
        name: "Logto User",
      })
        .setProtectedHeader({ alg: "RS256", kid: "rs-1" })
        .setIssuer(stub.issuer)
        .setAudience("tyco-client-id")
        .setSubject("sub-logto")
        .setExpirationTime("5m")
        .sign(stub.rsPrivate);

      const accountId = "0193a000-0000-7000-8000-000000000099";
      const productId = "0193a000-0000-7000-8000-000000000001";
      let resolvedInput: Record<string, unknown> | undefined;

      const db = {
        product: {
          findUnique: async () => null,
          findFirst: async () => ({ id: productId }),
        },
        billingAccount: {
          findUnique: async () => ({
            id: accountId,
            email: "logto@example.com",
            emailVerifiedAt: new Date("2026-01-01T00:00:00.000Z"),
            country: null,
            locale: "en",
            status: "active",
            owner: { displayName: "Logto User" },
            wallets: [],
          }),
        },
        subscription: { findMany: async () => [] },
        planGrant: { findMany: async () => [] },
      } as unknown as Database;

      const resolver = {
        resolveOrCreate: async (input: Record<string, unknown>) => {
          resolvedInput = input;
          return {
            identityId: "id-logto",
            accountId,
            status: "active",
            email: input.email ?? null,
            emailVerifiedAt: input.emailVerified ? new Date() : null,
            created: false,
          };
        },
      } as unknown as IdentityResolverService;

      const controller = new MeController(
        db,
        {} as WalletService,
        undefined,
        new OidcJwtVerifier(),
        resolver,
      );

      const result = await controller.account(
        `Bearer ${accessToken}`,
        undefined,
        idToken,
      );

      expect(resolvedInput?.email).toBe("logto@example.com");
      expect(resolvedInput?.emailVerified).toBe(true);
      expect(resolvedInput?.displayName).toBe("Logto User");
      expect(result.email).toBe("logto@example.com");
      expect(result.emailVerified).toBe(true);
      expect(result.displayName).toBe("Logto User");
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      await stub.close();
    }
  });
});
