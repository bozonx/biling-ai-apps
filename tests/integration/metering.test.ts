import "reflect-metadata";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { Server } from "node:http";
import { NestFactory } from "@nestjs/core";
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from "@nestjs/platform-fastify";
import { Module } from "@nestjs/common";
import { Database } from "../../apps/api/src/database.js";
import { WalletService } from "../../apps/api/src/wallet.js";
import { BillingController } from "../../apps/api/src/billing-controller.js";
import { IdentityResolverService } from "../../apps/api/src/identity-resolver.js";
import { InternalServiceAuth } from "../../apps/api/src/internal-auth.js";
import { InternalController } from "../../apps/api/src/internal-controller.js";
import { OidcJwtVerifier } from "../../apps/api/src/oidc.js";
import { formatPrefixedApiKey } from "../../packages/contracts/src/index.js";
import nock from "nock";

const TEST_PRODUCT_KEY = formatPrefixedApiKey(
  "product",
  "TestMeteringKey123456",
);

function completionGate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

@Module({
  providers: [
    Database,
    WalletService,
    OidcJwtVerifier,
    IdentityResolverService,
    InternalServiceAuth,
  ],
  controllers: [BillingController, InternalController],
})
class TestApiModule {}

test("gateway reserves, records provider usage durably and retries commit across a restart", async () => {
  if (nock.isActive()) nock.restore();
  const postgres = await new PostgreSqlContainer("postgres:18-alpine").start();
  const previous = { ...process.env };
  process.env.DATABASE_URL = postgres.getConnectionUri();
  process.env.REDIS_HOST = "localhost";
  process.env.REDIS_PORT = "6379";
  process.env.GATEWAY_PORT = "3011";
  process.env.GATEWAY_SERVICE_API_KEYS = "test-internal-service-key";
  process.env.GEMINI_API_KEY = "test-google-key";
  let api: NestFastifyApplication | undefined;
  let gateway: NestFastifyApplication | undefined;
  try {
    execFileSync("pnpm", ["db:deploy"], { env: process.env, stdio: "pipe" });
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
      data: { code: "tyco-metering", name: "TyCo" },
    });
    await db.productApiKey.create({
      data: {
        productId: product.id,
        prefix: "test",
        keyHash: createHash("sha256").update(TEST_PRODUCT_KEY).digest("hex"),
        scopes: ["holds:write"],
      },
    });
    const identity = await db.identity.create({ data: {} });
    const account = await db.billingAccount.create({
      data: { ownerIdentityId: identity.id, personalOwnerId: identity.id },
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
        tiers: [{ fromCostNanos: "0", multiplierBps: 20000 }],
        effectiveFrom: now,
        publishedAt: now,
      },
    });
    const route = await db.aiModel.create({
      data: { provider: "google", model: "gemini-2.5-flash", kind: "llm" },
    });
    await db.productAiModel.create({
      data: { productId: product.id, modelId: route.id },
    });
    await db.modelPriceVersion.create({
      data: {
        modelId: route.id,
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
    const draft = await db.modelPriceVersion.findFirstOrThrow({
      where: { modelId: route.id },
    });
    await db.modelPriceVersion.update({
      where: { id: draft.id },
      data: { publishedAt: now },
    });
    const feature = await db.productFeature.create({
      data: { productId: product.id, key: "chat", pricing: "metered" },
    });
    await wallets.grant(product.id, "seed", {
      accountId: account.id,
      amountMilli: "100000",
      creditRateVersionId: rate.id,
    });

    const { AppModule, GatewayService } =
      await import("../../apps/gateway/src/module.js");
    gateway = await NestFactory.create<NestFastifyApplication>(
      AppModule,
      new FastifyAdapter(),
      { logger: false },
    );
    gateway.setGlobalPrefix("api/v1");
    await gateway.listen(0, "127.0.0.1");
    const service = gateway.get(GatewayService);
    if (service.timer) clearInterval(service.timer);
    nock.activate();
    const outage = nock(await api.getUrl(), { allowUnmocked: true })
      .persist()
      .post(/\/metering\/.*\/commit/)
      .reply(503, {});
    const provider = nock("https://generativelanguage.googleapis.com")
      .post(/generateContent/)
      .reply(200, {
        candidates: [
          {
            content: { role: "model", parts: [{ text: "Hello" }] },
            finishReason: "STOP",
          },
        ],
        usageMetadata: {
          promptTokenCount: 10,
          candidatesTokenCount: 3,
          totalTokenCount: 13,
        },
      });
    const input = {
      accountId: account.id,
      featureId: feature.id,
      modelId: route.id,
      messages: [{ role: "user", content: "Hello" }],
      maxOutputTokens: 20,
    };
    const response = await fetch(`${await gateway.getUrl()}/api/v1/generate`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${TEST_PRODUCT_KEY}`,
        "idempotency-key": "request-1",
        "content-type": "application/json",
      },
      body: JSON.stringify(input),
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ text: "Hello" });
    expect(provider.isDone()).toBe(true);
    await service.outbox.flush();
    expect(await db.usageEvent.count()).toBe(0);
    const pending = await service.pool.query(
      `SELECT * FROM gateway.commit_outbox WHERE request_key='request-1'`,
    );
    expect(pending.rows[0].state).toBe("pending");
    outage.persist(false);
    nock.cleanAll();
    await gateway.close();
    gateway = undefined;
    gateway = await NestFactory.create<NestFastifyApplication>(
      AppModule,
      new FastifyAdapter(),
      { logger: false },
    );
    gateway.setGlobalPrefix("api/v1");
    await gateway.listen(0, "127.0.0.1");
    const restarted = gateway.get(GatewayService);
    if (restarted.timer) clearInterval(restarted.timer);
    await restarted.pool.query(
      `UPDATE gateway.commit_outbox SET next_attempt_at=now()`,
    );
    await restarted.outbox.flush();
    const usage = await db.usageEvent.findFirstOrThrow();
    expect(usage).toMatchObject({
      costNanos: 16000n,
      creditsChargedMilli: 32n,
      costSource: "price_table",
      modelId: route.id,
      isLate: false,
    });
    expect(await wallets.balance(account.id, product.id)).toMatchObject({
      balanceMilli: 99968n,
      heldMilli: 0n,
    });
    const authCtx = {
      mode: "s2s" as const,
      productId: product.id,
      productCode: product.code,
      principalKey: "s2s:test",
    };
    const repeated = await restarted.call(
      authCtx,
      "request-1",
      input as Parameters<typeof restarted.call>[2],
    );
    expect(repeated).toEqual({ text: "Hello" });
    expect(await db.usageEvent.count()).toBe(1);
    nock("https://generativelanguage.googleapis.com")
      .post(/generateContent/)
      .reply(400, {
        error: {
          message: "Invalid request",
          status: "INVALID_ARGUMENT",
          code: 400,
        },
      });
    await expect(
      restarted.call(
        authCtx,
        "provider-rejected",
        input as Parameters<typeof restarted.call>[2],
      ),
    ).rejects.toThrow();
    await restarted.outbox.flush();
    expect(await wallets.balance(account.id, product.id)).toMatchObject({
      heldMilli: 0n,
      balanceMilli: 99968n,
    });
    expect(
      await db.creditHold.findFirst({
        where: { idempotencyKey: "provider-rejected" },
      }),
    ).toMatchObject({ status: "committed" });
    for (const stream of [false, true]) {
      const key = stream ? "cancelled-stream" : "cancelled-completion";
      const abortClient = new AbortController();
      const reserved = completionGate();
      const clientClosed = completionGate();
      const resumeReserve = completionGate();
      const httpServer: Server = gateway.getHttpServer();
      httpServer.prependOnceListener("request", (_request, response) => {
        response.once("close", clientClosed.resolve);
      });
      const reserve = restarted.billing.reserveMetered.bind(restarted.billing);
      restarted.billing.reserveMetered = async (...args) => {
        const result = await reserve(...args);
        reserved.resolve();
        await resumeReserve.promise;
        return result;
      };
      const upstream = nock("https://generativelanguage.googleapis.com")
        .post(/generateContent|streamGenerateContent/)
        .reply(500);
      const request = fetch(
        `${await gateway.getUrl()}/api/v1/chat/completions`,
        {
          method: "POST",
          signal: abortClient.signal,
          headers: {
            authorization: `Bearer ${TEST_PRODUCT_KEY}`,
            "idempotency-key": key,
            "x-billing-account-id": account.id,
            "x-billing-feature-id": feature.id,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            model: "google/gemini-2.5-flash",
            messages: input.messages,
            max_tokens: 20,
            stream,
          }),
        },
      ).then(
        (result) => result,
        (error: unknown) => error,
      );
      try {
        await Promise.race([
          reserved.promise,
          request.then(() => {
            throw new Error("Request completed before the reserve");
          }),
        ]);
        abortClient.abort();
        await clientClosed.promise;
        expect(await request).toMatchObject({ name: "AbortError" });
      } finally {
        resumeReserve.resolve();
        restarted.billing.reserveMetered = reserve;
      }
      let holdStatus: string | undefined;
      for (let attempt = 0; attempt < 100; attempt++) {
        await restarted.outbox.flush();
        const hold = await db.creditHold.findFirst({
          where: { idempotencyKey: key },
        });
        holdStatus = hold?.status;
        if (holdStatus === "released") break;
        await delay(20);
      }
      expect(holdStatus).toBe("released");
      expect(upstream.isDone()).toBe(false);
      nock.cleanAll();
    }
    expect(await wallets.balance(account.id, product.id)).toMatchObject({
      balanceMilli: 99968n,
      heldMilli: 0n,
    });

    const late = await wallets.reserveMetered(product.id, "late", {
      accountId: account.id,
      featureId: feature.id,
      modelId: route.id,
      meters: { input_tokens: "1", output_tokens: "1" },
    });
    await db.creditHold.update({
      where: { id: late.hold.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    await wallets.expireHolds();
    expect(
      await wallets.close(product.id, late.hold.id, "release"),
    ).toMatchObject({ status: "expired" });
    await wallets.close(product.id, late.hold.id, "commit", undefined, {
      meters: { input_tokens: "2", output_tokens: "2" },
      status: "partial",
    });
    expect(await wallets.history(account.id, product.id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ partialUsage: true, deltaMilli: -12n }),
      ]),
    );
    expect(
      await db.usageEvent.findFirst({ where: { holdId: late.hold.id } }),
    ).toMatchObject({ isLate: true, creditsChargedMilli: 12n });
    expect(
      await db.adminTask.count({
        where: { dedupeKey: `metering:${late.hold.id}` },
      }),
    ).toBe(1);
    await wallets.close(product.id, late.hold.id, "commit", undefined, {
      meters: { output_tokens: "2", input_tokens: "2" },
      status: "ok",
    });
    await expect(
      wallets.close(product.id, late.hold.id, "commit", undefined, {
        meters: { input_tokens: "3", output_tokens: "2" },
        status: "ok",
      }),
    ).rejects.toThrow();
    const released = await wallets.reserveMetered(product.id, "released-late", {
      accountId: account.id,
      featureId: feature.id,
      modelId: route.id,
      meters: { input_tokens: "1", output_tokens: "1" },
    });
    await wallets.close(product.id, released.hold.id, "release");
    await wallets.close(product.id, released.hold.id, "commit", undefined, {
      meters: { input_tokens: "0", output_tokens: "0" },
      status: "partial",
    });
    expect(
      await db.usageEvent.findFirst({ where: { holdId: released.hold.id } }),
    ).toMatchObject({ isLate: true, status: "partial" });
    const ancient = await wallets.reserveMetered(product.id, "outside-window", {
      accountId: account.id,
      featureId: feature.id,
      modelId: route.id,
      meters: { input_tokens: "1", output_tokens: "1" },
    });
    await db.creditHold.update({
      where: { id: ancient.hold.id },
      data: { expiresAt: new Date(0) },
    });
    const beforeAncient = await wallets.balance(account.id, product.id);
    await wallets.close(product.id, ancient.hold.id, "commit", undefined, {
      meters: { input_tokens: "2", output_tokens: "2" },
      status: "ok",
    });
    expect(await wallets.balance(account.id, product.id)).toMatchObject({
      balanceMilli: beforeAncient.balanceMilli,
    });
    expect(
      await db.usageEvent.findFirst({ where: { holdId: ancient.hold.id } }),
    ).toMatchObject({
      costNanos: 6000n,
      creditsChargedMilli: 0n,
      isLate: true,
    });
    const zero = await wallets.reserveMetered(product.id, "zero", {
      accountId: account.id,
      featureId: feature.id,
      modelId: route.id,
      meters: { input_tokens: "1", output_tokens: "1" },
    });
    await wallets.close(product.id, zero.hold.id, "commit", undefined, {
      meters: { input_tokens: "0", output_tokens: "0" },
      status: "ok",
    });
    expect(
      await db.usageEvent.findFirst({ where: { holdId: zero.hold.id } }),
    ).toMatchObject({ creditsChargedMilli: 0n, costNanos: 0n });
    const small = await wallets.reserveMetered(product.id, "debt", {
      accountId: account.id,
      featureId: feature.id,
      modelId: route.id,
      meters: { input_tokens: "1", output_tokens: "1" },
    });
    const changed = await db.modelPriceVersion.create({
      data: {
        modelId: route.id,
        version: 2,
        source: "manual",
        effectiveFrom: new Date(),
        items: {
          create: [
            { meter: "input_tokens", unitNanos: 9000n, per: 1n },
            { meter: "output_tokens", unitNanos: 9000n, per: 1n },
          ],
        },
      },
    });
    const changedAt = new Date();
    await db.modelPriceVersion.update({
      where: { id: changed.id },
      data: { publishedAt: changedAt, effectiveFrom: changedAt },
    });
    await db.creditRateVersion.create({
      data: {
        productId: product.id,
        version: 2,
        creditValueMicros: 100n,
        effectiveFrom: changedAt,
        publishedAt: changedAt,
      },
    });
    const balance = await wallets.balance(account.id, product.id);
    const protectedHold = await wallets.reserve(product.id, "protected", {
      accountId: account.id,
      featureId: feature.id,
      amountMilli: (balance.balanceMilli - small.hold.amountMilli).toString(),
    });
    await db.creditHold.update({
      where: { id: small.hold.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    await wallets.expireHolds();
    await wallets.close(product.id, small.hold.id, "commit", undefined, {
      meters: { input_tokens: "100", output_tokens: "100" },
      status: "partial",
    });
    expect(await wallets.balance(account.id, product.id)).toMatchObject({
      heldMilli: protectedHold.amountMilli,
      balanceMilli: protectedHold.amountMilli,
      debtMilli: 594n,
    });
    expect(
      await db.creditLedgerEntry.findFirst({
        where: { holdId: small.hold.id, reason: "debt" },
      }),
    ).toMatchObject({ amountMilli: 594n });
    const debtLedger = await db.creditLedgerEntry.aggregate({
      where: { accountId: account.id, productId: product.id, reason: "debt" },
      _sum: { amountMilli: true },
    });
    expect(debtLedger._sum.amountMilli).toBe(594n);

    const videoModel = await db.aiModel.create({
      data: {
        provider: "google",
        model: "test-video",
        kind: "video",
        capabilities: { resolutions: ["1080p"] },
      },
    });
    await db.productAiModel.create({
      data: { productId: product.id, modelId: videoModel.id },
    });
    const videoPrice = await db.modelPriceVersion.create({
      data: {
        modelId: videoModel.id,
        version: 1,
        source: "manual",
        effectiveFrom: now,
        items: {
          create: {
            meter: "video_seconds",
            unitNanos: 500n,
            tier: { type: "attributes", attributes: { resolution: "1080p" } },
          },
        },
      },
    });
    await db.modelPriceVersion.update({
      where: { id: videoPrice.id },
      data: { publishedAt: now },
    });
    const videoIdentity = await db.identity.create({ data: {} });
    const videoAccount = await db.billingAccount.create({
      data: {
        ownerIdentityId: videoIdentity.id,
        personalOwnerId: videoIdentity.id,
      },
    });
    await wallets.grant(product.id, "seed-video", {
      accountId: videoAccount.id,
      amountMilli: "10000",
      creditRateVersionId: rate.id,
    });
    const { hold: videoHold } = await wallets.reserveMetered(
      product.id,
      "video",
      {
        accountId: videoAccount.id,
        featureId: feature.id,
        modelId: videoModel.id,
        meters: { video_seconds: "2" },
        dimensions: { resolution: "1080p" },
      },
    );
    expect(videoHold.estimatedCostNanos).toBe(1000n);
    const extendedVideoHold = await wallets.extendHold(
      product.id,
      videoHold.id,
      300,
      { video_seconds: "4" },
    );
    expect(extendedVideoHold.estimatedCostNanos).toBe(2000n);
    await wallets.close(product.id, videoHold.id, "commit", undefined, {
      meters: { video_seconds: "3" },
      status: "ok",
    });
    const videoUsage = await db.usageEvent.findFirstOrThrow({
      where: { holdId: videoHold.id },
    });
    expect(videoUsage.costNanos).toBe(1500n);
    expect(videoUsage.pricingDimensions).toEqual({ resolution: "1080p" });
  } finally {
    nock.cleanAll();
    if (nock.isActive()) nock.restore();
    if (gateway) await gateway.close();
    if (api) await api.close();
    await postgres.stop();
    for (const key of Object.keys(process.env))
      if (!(key in previous)) delete process.env[key];
    Object.assign(process.env, previous);
  }
}, 120000);

test("gateway OpenAI-compatible /models and /chat/completions (JSON + SSE) bill credits in dev mode", async () => {
  if (nock.isActive()) nock.restore();
  const postgres = await new PostgreSqlContainer("postgres:18-alpine").start();
  const previous = { ...process.env };
  process.env.DATABASE_URL = postgres.getConnectionUri();
  process.env.REDIS_HOST = "localhost";
  process.env.REDIS_PORT = "6379";
  process.env.GATEWAY_PORT = "3011";
  process.env.NODE_ENV = "development";
  process.env.DEV_ACCOUNT_ENABLED = "true";
  process.env.GATEWAY_SERVICE_API_KEYS = "test-internal-service-key";
  process.env.GEMINI_API_KEY = "test-google-key";
  process.env.OPENROUTER_API_KEY = "test-openrouter-key";
  let api: NestFastifyApplication | undefined;
  let gateway: NestFastifyApplication | undefined;
  try {
    execFileSync("pnpm", ["db:deploy"], { env: process.env, stdio: "pipe" });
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
      data: { code: "tyco-openai-compat", name: "TyCo" },
    });
    await db.productApiKey.create({
      data: {
        productId: product.id,
        prefix: "test",
        keyHash: createHash("sha256").update(TEST_PRODUCT_KEY).digest("hex"),
        scopes: ["holds:write"],
      },
    });
    const identity = await db.identity.create({ data: {} });
    const account = await db.billingAccount.create({
      data: { ownerIdentityId: identity.id, personalOwnerId: identity.id },
    });
    process.env.DEV_ACCOUNT_ID = account.id;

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
        tiers: [{ fromCostNanos: "0", multiplierBps: 20000 }],
        effectiveFrom: now,
        publishedAt: now,
      },
    });
    const googleRoute = await db.aiModel.create({
      data: { provider: "google", model: "gemini-2.5-flash", kind: "llm" },
    });
    const openRouterRoute = await db.aiModel.create({
      data: { provider: "openrouter", model: "test/model", kind: "llm" },
    });
    await db.productAiModel.createMany({
      data: [
        { productId: product.id, modelId: googleRoute.id, isActive: true },
        { productId: product.id, modelId: openRouterRoute.id, isActive: true },
      ],
    });
    for (const r of [googleRoute, openRouterRoute]) {
      const pv = await db.modelPriceVersion.create({
        data: {
          modelId: r.id,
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
        where: { id: pv.id },
        data: { publishedAt: now },
      });
    }
    await db.productFeature.create({
      data: {
        productId: product.id,
        key: "llm.chat",
        pricing: "metered",
        defaultModelId: googleRoute.id,
      },
    });
    await wallets.grant(product.id, "seed-openai-compat", {
      accountId: account.id,
      amountMilli: "50000",
      creditRateVersionId: rate.id,
    });

    const { AppModule: GatewayModule, GatewayService } =
      await import("../../apps/gateway/src/module.js");
    gateway = await NestFactory.create<NestFastifyApplication>(
      GatewayModule,
      new FastifyAdapter(),
      { logger: false },
    );
    gateway.setGlobalPrefix("api/v1", { exclude: ["health"] });
    await gateway.listen(0, "127.0.0.1");
    const gatewayUrl = await gateway.getUrl();

    // 0. Invalid product API key returns 401
    const unauthorizedRes = await fetch(`${gatewayUrl}/api/v1/models`, {
      headers: { Authorization: "Bearer invalid-key" },
    });
    expect(unauthorizedRes.status).toBe(401);

    // 1. List models
    const modelsRes = await fetch(`${gatewayUrl}/api/v1/models`, {
      headers: { Authorization: `Bearer ${TEST_PRODUCT_KEY}` },
    });
    expect(modelsRes.status).toBe(200);
    const modelsBody = (await modelsRes.json()) as {
      object: string;
      data: Array<{ id: string; configured: boolean }>;
    };
    expect(modelsBody.object).toBe("list");
    expect(modelsBody.data.map((m) => m.id)).toEqual([
      "google/gemini-2.5-flash",
      "openrouter/test/model",
    ]);

    // 2. Non-streaming chat completion (uses DEV_ACCOUNT_ID + auto llm.chat feature)
    nock.activate();
    nock("https://generativelanguage.googleapis.com")
      .post(/generateContent/)
      .reply(200, {
        candidates: [
          {
            content: { role: "model", parts: [{ text: "Hi from Gemini" }] },
            finishReason: "STOP",
          },
        ],
        usageMetadata: {
          promptTokenCount: 10,
          candidatesTokenCount: 5,
          totalTokenCount: 15,
        },
      });

    const chatRes = await fetch(`${gatewayUrl}/api/v1/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${TEST_PRODUCT_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "google/gemini-2.5-flash",
        messages: [
          { role: "system", content: "Be brief" },
          { role: "user", content: "Hi" },
        ],
        max_tokens: 50,
      }),
    });
    expect(chatRes.status).toBe(200);
    const chatBody = (await chatRes.json()) as {
      object: string;
      choices: Array<{
        message: { content: string };
        finish_reason: string;
      }>;
      usage: { prompt_tokens: number; completion_tokens: number };
    };
    expect(chatBody.object).toBe("chat.completion");
    expect(chatBody.choices[0]?.message.content).toBe("Hi from Gemini");
    expect(chatBody.usage.prompt_tokens).toBe(10);
    expect(chatBody.usage.completion_tokens).toBe(5);

    // 3. Streaming SSE chat completion via OpenRouter
    const ssePayload = [
      'data: {"id":"or-1","object":"chat.completion.chunk","created":1,"model":"test/model","choices":[{"index":0,"delta":{"role":"assistant","content":"Streamed "},"finish_reason":null}]}\n\n',
      'data: {"id":"or-1","object":"chat.completion.chunk","created":1,"model":"test/model","choices":[{"index":0,"delta":{"content":"answer"},"finish_reason":"stop"}]}\n\n',
      'data: {"id":"or-1","object":"chat.completion.chunk","created":1,"model":"test/model","choices":[],"usage":{"prompt_tokens":8,"completion_tokens":2,"total_tokens":10,"cost":0.00001}}\n\n',
      "data: [DONE]\n\n",
    ].join("");
    nock("https://openrouter.ai")
      .post("/api/v1/chat/completions")
      .reply(200, ssePayload, { "content-type": "text/event-stream" });

    const streamRes = await fetch(`${gatewayUrl}/api/v1/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${TEST_PRODUCT_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "openrouter/test/model",
        messages: [{ role: "user", content: "Stream please" }],
        max_tokens: 50,
        stream: true,
        stream_options: { include_usage: true },
      }),
    });
    expect(streamRes.status).toBe(200);
    expect(streamRes.headers.get("content-type")).toContain(
      "text/event-stream",
    );
    const sseText = await streamRes.text();
    expect(sseText).toContain("Streamed ");
    expect(sseText).toContain("answer");
    expect(sseText).toContain('"prompt_tokens":8');
    expect(sseText).toContain("data: [DONE]");

    await gateway.get(GatewayService).outbox.flush();
    // Google: (10*1000 + 5*2000) = 20000 nanos * 2 / 1000 = 40 milli
    // OpenRouter: 10000 nanos * 2 / 1000 = 20 milli
    expect(await wallets.balance(account.id, product.id)).toMatchObject({
      balanceMilli: 49940n,
      heldMilli: 0n,
      debtMilli: 0n,
    });
    const { ProviderJobs } =
      await import("../../apps/gateway/src/provider-jobs.js");
    const gatewayService = gateway.get(GatewayService);
    const feature = await db.productFeature.findFirstOrThrow({
      where: { productId: product.id, key: "llm.chat" },
    });
    let submissions = 0;
    const adapters = new Map([
      [
        "example",
        {
          async submit() {
            submissions++;
            return "external-id";
          },
          async poll(_request: unknown, externalId: string) {
            expect(externalId).toBe("external-id");
            return {
              state: "succeeded" as const,
              response: { text: "Completed" },
              usage: {
                meters: {},
                items: [
                  { meter: "output_tokens", quantity: "2" },
                  { meter: "reasoning_tokens", quantity: "1" },
                ],
              },
            };
          },
        },
      ],
    ]);
    const jobInput = {
      key: "async-example",
      fingerprint: "request",
      productId: product.id,
      adapterId: "example",
      request: {},
      estimate: {
        accountId: account.id,
        featureId: feature.id,
        modelId: googleRoute.id,
        meters: { output_tokens: "3" },
      },
      deadline: new Date(Date.now() + 60_000),
    };
    const jobs = new ProviderJobs(
      gatewayService.pool,
      gatewayService.billing,
      adapters,
    );
    expect(
      await Promise.all([jobs.schedule(jobInput), jobs.schedule(jobInput)]),
    ).toEqual([
      { id: jobInput.key, result: null },
      { id: jobInput.key, result: null },
    ]);
    await jobs.tick();
    await gatewayService.pool.query(
      "UPDATE gateway.provider_job SET due_at=now()",
    );
    const recovered = new ProviderJobs(
      gatewayService.pool,
      gatewayService.billing,
      adapters,
    );
    await recovered.tick();
    await gatewayService.outbox.flush();
    expect(await recovered.schedule(jobInput)).toEqual({
      id: jobInput.key,
      result: { data: { text: "Completed" } },
    });
    expect(submissions).toBe(1);
    expect(
      await db.usageEvent.findFirst({
        where: { productId: product.id, outputTokens: 3n },
      }),
    ).toMatchObject({
      meters: { output_tokens: "2", reasoning_tokens: "1" },
      usageItems: [
        { meter: "output_tokens", quantity: "2" },
        { meter: "reasoning_tokens", quantity: "1" },
      ],
      creditsChargedMilli: 12n,
    });
    await db.productEntitlementKey.create({
      data: {
        productId: product.id,
        key: "byok.allowed",
        type: "bool",
        merge: "or",
        enumValues: [],
      },
    });
    await db.entitlementOverride.create({
      data: {
        productId: product.id,
        accountId: account.id,
        key: "byok.allowed",
        value: true,
        reason: "Integration test",
        createdBy: identity.id,
      },
    });
    await jobs.schedule({
      key: "async-byok",
      fingerprint: jobInput.fingerprint,
      productId: product.id,
      adapterId: jobInput.adapterId,
      request: jobInput.request,
      deadline: jobInput.deadline,
      byok: {
        accountId: account.id,
        featureId: feature.id,
        modelId: googleRoute.id,
      },
    });
    await jobs.tick();
    await gatewayService.pool.query(
      "UPDATE gateway.provider_job SET due_at=now()",
    );
    await recovered.tick();
    await gatewayService.outbox.flush();
    expect(
      await db.usageEvent.findFirst({
        where: { productId: product.id, byok: true },
      }),
    ).toMatchObject({
      creditsChargedMilli: 0n,
      outputTokens: 3n,
      holdId: null,
    });
  } finally {
    nock.cleanAll();
    if (nock.isActive()) nock.restore();
    if (gateway) await gateway.close();
    if (api) await api.close();
    await postgres.stop();
    for (const key of Object.keys(process.env))
      if (!(key in previous)) delete process.env[key];
    Object.assign(process.env, previous);
  }
}, 120000);
