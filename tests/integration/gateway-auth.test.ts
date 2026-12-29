import "reflect-metadata";
import { createServer, type Server } from "node:http";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from "@nestjs/platform-fastify";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { RedisContainer } from "@testcontainers/redis";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import nock from "nock";
import WebSocket, { WebSocketServer } from "ws";
import { formatPrefixedApiKey } from "../../packages/contracts/src/index.js";
import { Database } from "../../apps/api/src/database.js";
import { WalletService } from "../../apps/api/src/wallet.js";
import { BillingController } from "../../apps/api/src/billing-controller.js";
import { IdentityResolverService } from "../../apps/api/src/identity-resolver.js";
import { InternalServiceAuth } from "../../apps/api/src/internal-auth.js";
import {
  InternalController,
  PAT_RESOLVER,
  type PatResolver,
} from "../../apps/api/src/internal-controller.js";
import { OidcJwtVerifier } from "../../apps/api/src/oidc.js";
import { handleDeepgramLiveUpgrade } from "../../apps/gateway/src/stt-deepgram.js";

test("gateway enforces three-mode auth (User JWT, PAT, S2S), ignores spoofed accountId, and supports ws-ticket", async () => {
  if (nock.isActive()) nock.restore();

  const [postgres, redis] = await Promise.all([
    new PostgreSqlContainer("postgres:18-alpine").start(),
    new RedisContainer("redis:7-alpine").start(),
  ]);

  const previous = { ...process.env };
  const keyPair = await generateKeyPair("RS256");
  const publicJwk = await exportJWK(keyPair.publicKey);
  publicJwk.kid = "it-kid";
  publicJwk.alg = "RS256";
  publicJwk.use = "sig";

  let jwksServer: Server | undefined;
  let mockDgWss: WebSocketServer | undefined;
  let api: NestFastifyApplication | undefined;
  let gateway: NestFastifyApplication | undefined;
  let patMap = new Map<
    string,
    {
      keyId: string;
      accountId: string;
      identityId: string;
      status: "active" | "suspended" | "deleted";
      productId: string;
      productCode: string;
      scopes: string[];
    }
  >();

  try {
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
    const jwksAddr = jwksServer.address();
    const jwksPort =
      typeof jwksAddr === "object" && jwksAddr ? jwksAddr.port : 0;
    const issuer = `http://127.0.0.1:${jwksPort}`;

    process.env.DATABASE_URL = postgres.getConnectionUri();
    process.env.REDIS_HOST = redis.getHost();
    process.env.REDIS_PORT = String(redis.getMappedPort(6379));
    process.env.GATEWAY_PORT = "3011";
    process.env.GATEWAY_SERVICE_API_KEYS =
      "it-internal-current,it-internal-prev";
    process.env.USER_OIDC_ISSUER = issuer;
    process.env.USER_OIDC_AUDIENCE = "billing-api";
    process.env.USER_OIDC_JWKS_URL = `${issuer}/jwks`;
    process.env.OIDC_PRODUCT_CLIENTS = "tyco-desktop:tyco-auth";
    process.env.OPENAI_API_KEY = "test-openai-key";
    process.env.DEEPGRAM_API_KEY = "test-deepgram-key";

    execFileSync("pnpm", ["db:deploy"], { env: process.env, stdio: "pipe" });

    const testPatResolver: PatResolver = {
      resolvePat: async (apiKey) => patMap.get(apiKey) ?? null,
    };

    @Module({
      providers: [
        Database,
        WalletService,
        OidcJwtVerifier,
        IdentityResolverService,
        InternalServiceAuth,
        { provide: PAT_RESOLVER, useValue: testPatResolver },
      ],
      controllers: [BillingController, InternalController],
    })
    class TestApiModule {}

    api = await NestFactory.create<NestFastifyApplication>(
      TestApiModule,
      new FastifyAdapter(),
      { logger: false },
    );
    api.setGlobalPrefix("api/v1");
    await api.listen(0, "127.0.0.1");
    process.env.BILLING_API_URL = await api.getUrl();

    const db = api.get(Database);
    const wallets = api.get(WalletService);

    const product = await db.product.create({
      data: { code: "tyco-auth", name: "TyCo Auth" },
    });
    const s2sKey = formatPrefixedApiKey("product", "S2sIntegrationSecret1234");
    await db.productApiKey.create({
      data: {
        productId: product.id,
        prefix: "bill_prod",
        keyHash: createHash("sha256").update(s2sKey).digest("hex"),
        scopes: ["holds:write", "catalog:read"],
      },
    });

    const victimIdentity = await db.identity.create({ data: {} });
    const victimAccount = await db.billingAccount.create({
      data: {
        ownerIdentityId: victimIdentity.id,
        personalOwnerId: victimIdentity.id,
      },
    });
    const patIdentity = await db.identity.create({ data: {} });
    const patAccount = await db.billingAccount.create({
      data: {
        ownerIdentityId: patIdentity.id,
        personalOwnerId: patIdentity.id,
      },
    });

    const now = new Date();
    const rate = await db.creditRateVersion.create({
      data: {
        productId: product.id,
        version: 1,
        creditValueMicros: 1000n,
        effectiveFrom: now,
        publishedAt: now,
      },
    });
    await db.markupPolicyVersion.create({
      data: {
        productId: product.id,
        version: 1,
        tiers: [{ fromCostNanos: "0", multiplierBps: 10000 }],
        effectiveFrom: now,
        publishedAt: now,
      },
    });

    const llmModel = await db.aiModel.create({
      data: { provider: "openai", model: "gpt-4o-mini", kind: "llm" },
    });
    const sttModel = await db.aiModel.create({
      data: { provider: "deepgram", model: "nova-3", kind: "stt" },
    });
    await db.productAiModel.createMany({
      data: [
        { productId: product.id, modelId: llmModel.id },
        { productId: product.id, modelId: sttModel.id },
      ],
    });
    const llmDraft = await db.modelPriceVersion.create({
      data: {
        modelId: llmModel.id,
        version: 1,
        source: "manual",
        effectiveFrom: now,
        items: {
          create: [
            { meter: "input_tokens", unitNanos: 1000n, per: 1n },
            { meter: "output_tokens", unitNanos: 2000n, per: 1n },
          ],
        },
      },
    });
    await db.modelPriceVersion.update({
      where: { id: llmDraft.id },
      data: { publishedAt: now },
    });
    const sttDraft = await db.modelPriceVersion.create({
      data: {
        modelId: sttModel.id,
        version: 1,
        source: "manual",
        effectiveFrom: now,
        items: {
          create: [{ meter: "audio_seconds", unitNanos: 1000n, per: 1n }],
        },
      },
    });
    await db.modelPriceVersion.update({
      where: { id: sttDraft.id },
      data: { publishedAt: now },
    });

    await db.productFeature.createMany({
      data: [
        {
          productId: product.id,
          key: "llm.chat",
          pricing: "metered",
          defaultModelId: llmModel.id,
        },
        {
          productId: product.id,
          key: "stt.transcribe",
          pricing: "metered",
          defaultModelId: sttModel.id,
        },
        {
          productId: product.id,
          key: "stt.live",
          pricing: "metered",
          defaultModelId: sttModel.id,
        },
      ],
    });

    // Resolve JWT user lazily via API and grant credits to all three accounts
    const jwtResolved = await api.get(IdentityResolverService).resolveOrCreate({
      issuer,
      subject: "jwt-user-1",
      email: "jwt-user@example.com",
      emailVerified: true,
      productId: product.id,
    });
    for (const accId of [
      jwtResolved.accountId,
      patAccount.id,
      victimAccount.id,
    ]) {
      await wallets.grant(product.id, `seed-${accId}`, {
        accountId: accId,
        amountMilli: "100000",
        creditRateVersionId: rate.id,
      });
    }

    const patKey = formatPrefixedApiKey("pat", "PatIntegrationSecret12345");
    patMap = new Map([
      [
        patKey,
        {
          keyId: "pat-key-1",
          accountId: patAccount.id,
          identityId: patIdentity.id,
          status: "active",
          productId: product.id,
          productCode: product.code,
          scopes: ["ai:invoke"],
        },
      ],
    ]);

    const { AppModule, GatewayService } =
      await import("../../apps/gateway/src/module.js");
    gateway = await NestFactory.create<NestFastifyApplication>(
      AppModule,
      new FastifyAdapter(),
      { logger: false },
    );
    gateway.setGlobalPrefix("api/v1");
    await gateway.listen(0, "127.0.0.1");
    const gwService = gateway.get(GatewayService);
    if (gwService.timer) clearInterval(gwService.timer);
    const gwUrl = await gateway.getUrl();

    // Attach WS upgrade handler for Deepgram live WS ticket test
    mockDgWss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise<void>((r) => mockDgWss!.once("listening", r));
    const dgAddr = mockDgWss.address();
    const dgPort = typeof dgAddr === "object" && dgAddr ? dgAddr.port : 0;
    mockDgWss.on("connection", (ws) => {
      ws.on("message", () => {
        ws.send(JSON.stringify({ type: "Metadata", duration: 2 }));
        ws.close(1000);
      });
    });
    const gwWss = new WebSocketServer({ noServer: true });
    gateway.getHttpServer().on("upgrade", (req, socket, head) => {
      void handleDeepgramLiveUpgrade(req, socket, head, gwService, gwWss, {
        upstreamBaseUrl: `ws://127.0.0.1:${dgPort}`,
      });
    });

    nock.activate();
    nock("https://api.openai.com")
      .persist()
      .post("/v1/responses")
      .reply(200, {
        id: "resp_1",
        object: "response",
        created_at: 1,
        status: "completed",
        model: "gpt-4o-mini",
        output: [
          {
            id: "msg_1",
            type: "message",
            role: "assistant",
            status: "completed",
            content: [{ type: "output_text", text: "ok", annotations: [] }],
          },
        ],
        usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 },
      });
    nock("https://api.deepgram.com")
      .persist()
      .post(/\/v1\/listen/)
      .reply(200, {
        metadata: { duration: 3, request_id: "dg-1" },
        results: { channels: [{ alternatives: [{ transcript: "hello" }] }] },
      });

    const userJwt = await new SignJWT({
      azp: "tyco-desktop",
      email_verified: true,
    })
      .setProtectedHeader({ alg: "RS256", kid: "it-kid" })
      .setIssuer(issuer)
      .setAudience("billing-api")
      .setSubject("jwt-user-1")
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(keyPair.privateKey);

    const unverifiedJwt = await new SignJWT({
      azp: "tyco-desktop",
      email_verified: false,
    })
      .setProtectedHeader({ alg: "RS256", kid: "it-kid" })
      .setIssuer(issuer)
      .setAudience("billing-api")
      .setSubject("jwt-unverified-user")
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(keyPair.privateKey);

    // 0. Mode A rejects unverified email
    const unverifiedRes = await fetch(`${gwUrl}/api/v1/models`, {
      headers: { authorization: `Bearer ${unverifiedJwt}` },
    });
    expect(unverifiedRes.status).toBe(403);
    expect(await unverifiedRes.json()).toMatchObject({
      code: "EMAIL_NOT_VERIFIED",
    });

    // 1. Mode A (User JWT) LLM & STT ignore spoofed x-billing-account-id
    const jwtLlmRes = await fetch(`${gwUrl}/api/v1/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${userJwt}`,
        "x-billing-account-id": victimAccount.id,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: "openai/gpt-4o-mini",
        messages: [{ role: "user", content: "hi" }],
      }),
    });
    expect(jwtLlmRes.status).toBe(200);

    const jwtSttRes = await fetch(`${gwUrl}/api/v1/stt/deepgram/v1/listen`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${userJwt}`,
        "x-billing-account-id": victimAccount.id,
        "content-type": "application/json",
      },
      body: JSON.stringify({ url: "https://example.com/a.mp3" }),
    });
    expect(jwtSttRes.status).toBe(200);

    // 2. Mode B (PAT) LLM & STT ignore spoofed x-billing-account-id
    const patLlmRes = await fetch(`${gwUrl}/api/v1/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${patKey}`,
        "x-billing-account-id": victimAccount.id,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: "openai/gpt-4o-mini",
        messages: [{ role: "user", content: "hi" }],
      }),
    });
    expect(patLlmRes.status).toBe(200);

    const patSttRes = await fetch(`${gwUrl}/api/v1/stt/deepgram/v1/listen`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${patKey}`,
        "x-billing-account-id": victimAccount.id,
        "content-type": "application/json",
      },
      body: JSON.stringify({ url: "https://example.com/a.mp3" }),
    });
    expect(patSttRes.status).toBe(200);

    const flushAll = async () => {
      for (let i = 0; i < 20; i += 1) {
        await gwService.outbox.flush();
        const pending = await gwService.pool.query(
          `SELECT count(*)::int AS cnt FROM gateway.commit_outbox WHERE state='pending'`,
        );
        if ((pending.rows[0]?.cnt ?? 0) === 0) break;
        await new Promise((r) => setTimeout(r, 50));
      }
    };

    // Flush outbox and assert victimAccount was untouched while JWT & PAT accounts were charged
    await flushAll();
    expect(
      (await wallets.balance(victimAccount.id, product.id)).balanceMilli,
    ).toBe(100000n);
    expect(
      (await wallets.balance(jwtResolved.accountId, product.id)).balanceMilli,
    ).toBeLessThan(100000n);
    expect(
      (await wallets.balance(patAccount.id, product.id)).balanceMilli,
    ).toBeLessThan(100000n);

    // 3. Mode C (S2S ProductApiKey) still charges x-billing-account-id
    const s2sLlmRes = await fetch(`${gwUrl}/api/v1/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${s2sKey}`,
        "x-billing-account-id": victimAccount.id,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: "openai/gpt-4o-mini",
        messages: [{ role: "user", content: "hi" }],
      }),
    });
    expect(s2sLlmRes.status).toBe(200);
    await flushAll();
    expect(
      (await wallets.balance(victimAccount.id, product.id)).balanceMilli,
    ).toBeLessThan(100000n);

    // 4. Reject ?token= on WS upgrade
    const wsBaseUrl = gwUrl.replace(/^http:/, "ws:");
    const tokenInQueryStatus = await new Promise<number | undefined>(
      (resolve) => {
        const ws = new WebSocket(
          `${wsBaseUrl}/api/v1/stt/deepgram/v1/listen?token=${encodeURIComponent(userJwt)}`,
        );
        ws.on("unexpected-response", (_req, res) => resolve(res.statusCode));
        ws.on("open", () => {
          ws.close();
          resolve(200);
        });
        ws.on("error", () => resolve(undefined));
      },
    );
    expect(tokenInQueryStatus).toBe(401);

    // 5. Issue one-time ws-ticket and connect to Deepgram WS
    const ticketRes = await fetch(`${gwUrl}/api/v1/ws-ticket`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${userJwt}`,
        "x-billing-account-id": victimAccount.id,
        "content-type": "application/json",
      },
      body: JSON.stringify({ channel: "stt" }),
    });
    expect(ticketRes.status).toBe(200);
    const { ticket, expiresInSec } = (await ticketRes.json()) as {
      ticket: string;
      expiresInSec: number;
    };
    expect(expiresInSec).toBe(30);

    const wsOpened = await new Promise<boolean>((resolve) => {
      const ws = new WebSocket(
        `${wsBaseUrl}/api/v1/stt/deepgram/v1/listen?ticket=${encodeURIComponent(ticket)}`,
      );
      ws.on("open", () => {
        ws.send(Buffer.from("audio"));
      });
      ws.on("close", () => resolve(true));
      ws.on("error", () => resolve(false));
    });
    expect(wsOpened).toBe(true);

    // Reusing the same ticket must fail with 401
    const reuseStatus = await new Promise<number | undefined>((resolve) => {
      const ws = new WebSocket(
        `${wsBaseUrl}/api/v1/stt/deepgram/v1/listen?ticket=${encodeURIComponent(ticket)}`,
      );
      ws.on("unexpected-response", (_req, res) => resolve(res.statusCode));
      ws.on("open", () => {
        ws.close();
        resolve(200);
      });
      ws.on("error", () => resolve(undefined));
    });
    expect(reuseStatus).toBe(401);

    gwWss.close();
  } finally {
    nock.cleanAll();
    if (mockDgWss) {
      await new Promise<void>((resolve) => mockDgWss!.close(() => resolve()));
    }
    if (gateway) await gateway.close();
    if (api) await api.close();
    if (jwksServer) {
      await new Promise<void>((resolve) => jwksServer!.close(() => resolve()));
    }
    await postgres.stop();
    await redis.stop();
    process.env = previous;
  }
}, 120000);
