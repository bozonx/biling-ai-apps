import {
  isGatewayModelExecutable,
  supportsAiOperation,
} from "../../packages/contracts/src/index.js";
import {
  itemizedCost,
  modelCost,
  validateModelPrice,
} from "../../apps/api/src/metering.js";
import {
  providerUsage,
  usdToNanos,
} from "../../apps/gateway/src/provider-usage.js";
import {
  generate,
  ProviderRejected,
} from "../../apps/gateway/src/generation.js";
import nock from "nock";

afterEach(() => {
  nock.cleanAll();
});
test("prices tiers, minimum units and nano rounding", () => {
  const item = {
    meter: "input_tokens",
    unitNanos: 3n,
    per: 2n,
    minBillableUnits: null,
    tier: null,
  };
  expect(modelCost([item], { input_tokens: "1" })).toBe(2n);
  expect(
    modelCost(
      [item, { ...item, unitNanos: 6n, tier: { fromContextTokens: 10 } }],
      { input_tokens: "10" },
    ),
  ).toBe(30n);
  expect(
    modelCost([{ ...item, meter: "audio_seconds", minBillableUnits: 10n }], {
      audio_seconds: "1",
    }),
  ).toBe(15n);
  expect(
    modelCost(
      [
        {
          meter: "characters",
          unitNanos: 25_000_000_000n,
          per: 1_000_000n,
          minBillableUnits: null,
          tier: null,
        },
      ],
      { characters: "100" },
    ),
  ).toBe(2_500_000n);
  expect(
    modelCost(
      [
        {
          meter: "characters",
          unitNanos: 25_000_000_000n,
          per: 1_000_000n,
          minBillableUnits: null,
          tier: null,
        },
      ],
      { characters: "1" },
    ),
  ).toBe(25_000n);
  expect(() => modelCost([item], { images: "1" })).toThrow();
});
test("normalizes cache and thinking without charging tokens twice", () => {
  expect(
    providerUsage("google", {
      promptTokenCount: 10,
      cachedContentTokenCount: 4,
      candidatesTokenCount: 2,
      thoughtsTokenCount: 3,
    }).meters,
  ).toEqual({
    input_tokens: "6",
    cached_input_tokens: "4",
    output_tokens: "2",
    reasoning_tokens: "3",
  });
  expect(
    providerUsage("openrouter", {
      prompt_tokens: 10,
      completion_tokens: 4,
      cost: 0.000001,
    }).providerCostNanos,
  ).toBe("1000");
  expect(() =>
    providerUsage("openrouter", { prompt_tokens: 1, completion_tokens: 1 }),
  ).toThrow();
});
test("ai-kit calls Google and persists usage before returning an answer", async () => {
  const scope = nock("https://generativelanguage.googleapis.com")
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
  const captured: unknown[] = [];
  const result = await generate(
    {
      provider: "google",
      model: "gemini-2.5-flash",
      kind: "llm",
      variant: "standard",
    },
    [{ role: "user", content: "Hello" }],
    20,
    { google: "test-key" },
    fetch,
    async (usage) => {
      captured.push(usage);
    },
  );
  expect(result.response.text).toBe("Hello");
  expect(captured).toHaveLength(1);
  expect(result.usage.meters).toEqual({
    input_tokens: "10",
    output_tokens: "3",
  });
  expect(scope.isDone()).toBe(true);
});
test("provider rejection can release the hold", async () => {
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
    generate(
      {
        provider: "google",
        model: "gemini-2.5-flash",
        kind: "llm",
        variant: "standard",
      },
      [{ role: "user", content: "Hello" }],
      20,
      { google: "test-key" },
    ),
  ).rejects.toBeInstanceOf(ProviderRejected);
});

test("ai-kit preserves the actual OpenRouter cost", async () => {
  const scope = nock("https://openrouter.ai")
    .post("/api/v1/chat/completions")
    .reply(200, {
      id: "chatcmpl-test",
      object: "chat.completion",
      created: 1,
      model: "test/model",
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: "Hello" },
          finish_reason: "stop",
        },
      ],
      usage: {
        prompt_tokens: 10,
        completion_tokens: 3,
        total_tokens: 13,
        cost: 0.000012345,
      },
    });
  const result = await generate(
    {
      provider: "openrouter",
      model: "test/model",
      kind: "llm",
      variant: "standard",
    },
    [{ role: "user", content: "Hello" }],
    20,
    { openrouter: "test-key" },
  );
  expect(result.usage.providerCostNanos).toBe("12345");
  expect(scope.isDone()).toBe(true);
});

test("converts provider USD decimals to nanos without float multiplication", () => {
  expect(usdToNanos(0.0000000001)).toBe("1");
  expect(usdToNanos(0.000123456789)).toBe("123457");
  expect(usdToNanos(1)).toBe("1000000000");
  expect(() => usdToNanos(Infinity)).toThrow();
});

test("falls back cached and reasoning token meters to base token rates when unpriced", () => {
  const items = [
    {
      meter: "input_tokens",
      unitNanos: 1000n,
      per: 1000n,
      minBillableUnits: null,
      tier: null,
    },
    {
      meter: "output_tokens",
      unitNanos: 4000n,
      per: 1000n,
      minBillableUnits: null,
      tier: null,
    },
  ];
  expect(
    modelCost(items, {
      input_tokens: "600",
      cached_input_tokens: "400",
      cache_write_tokens: "100",
      output_tokens: "200",
      reasoning_tokens: "300",
    }),
  ).toBe(1100n + 2000n);
});

test("distinguishes gateway-executable models from S2S-only models in contract", () => {
  expect(
    isGatewayModelExecutable({
      provider: "openai",
      kind: "llm",
      variant: "standard",
    }),
  ).toBe(true);
  expect(
    isGatewayModelExecutable({
      provider: "openai",
      kind: "llm",
      variant: "batch",
    }),
  ).toBe(false);
  expect(
    isGatewayModelExecutable({
      provider: "mistral",
      kind: "llm",
      variant: "standard",
    }),
  ).toBe(false);
  expect(
    isGatewayModelExecutable({
      provider: "deepgram",
      kind: "stt",
      variant: "standard",
    }),
  ).toBe(true);
  expect(
    isGatewayModelExecutable({
      provider: "deepgram",
      kind: "tts",
      variant: "standard",
    }),
  ).toBe(false);
});

test("WalletService.extendHold tops up metered hold and rejects insufficient credits", async () => {
  const { WalletService } = await import("../../apps/api/src/wallet.js");
  const makeDb = (balanceMilli: bigint, heldMilli: bigint) => {
    const holdState = {
      id: "0193a000-0000-7000-8000-000000000999",
      productId: "0193a000-0000-7000-8000-000000000001",
      accountId: "0193a000-0000-7000-8000-000000000002",
      featureId: "0193a000-0000-7000-8000-000000000007",
      modelId: "0193a000-0000-7000-8000-000000000201",
      modelPriceVersionId: "0193a000-0000-7000-8000-000000000301",
      creditRateVersionId: "0193a000-0000-7000-8000-000000000302",
      markupPolicyVersionId: "0193a000-0000-7000-8000-000000000303",
      status: "open",
      amountMilli: 1000n,
      estimatedCostNanos: 10_000_000n,
      createdAt: new Date("2026-01-01T00:00:00Z"),
      expiresAt: new Date(Date.now() + 60_000),
    };
    const updatedWallets: unknown[] = [];
    const updatedHolds: unknown[] = [];
    const tx = {
      billingAccount: {
        findUnique: async () => ({ id: holdState.accountId, status: "active" }),
        findUniqueOrThrow: async () => ({
          id: holdState.accountId,
          status: "active",
        }),
      },
      product: {
        findUnique: async () => ({
          id: holdState.productId,
          code: "tyco",
          status: "active",
          settings: {},
        }),
        findUniqueOrThrow: async () => ({
          id: holdState.productId,
          code: "tyco",
          status: "active",
          settings: {},
        }),
      },
      creditHold: {
        groupBy: async () => [],
        findFirst: async () => holdState,
        findUniqueOrThrow: async () => holdState,
        update: async (args: { data: Record<string, unknown> }) => {
          updatedHolds.push(args.data);
          return { ...holdState, ...args.data };
        },
      },
      creditWallet: {
        upsert: async () => ({
          accountId: holdState.accountId,
          productId: holdState.productId,
          balanceMilli,
          heldMilli,
          debtMilli: 0n,
          nextExpiryAt: null,
          nextAccrualAt: null,
        }),
        findUniqueOrThrow: async () => ({
          accountId: holdState.accountId,
          productId: holdState.productId,
          balanceMilli,
          heldMilli,
          debtMilli: 0n,
          nextExpiryAt: null,
          nextAccrualAt: null,
        }),
        update: async (args: { data: Record<string, unknown> }) => {
          updatedWallets.push(args.data);
          return {};
        },
      },
      creditBucket: {
        findMany: async (args?: {
          where?: { expiredAt?: unknown; expiresAt?: unknown };
        }) => {
          if (args?.where && "expiresAt" in args.where) return [];
          return [{ remainingMilli: balanceMilli, expiresAt: null }];
        },
        findFirst: async () => null,
      },
      planGrant: { findMany: async () => [] },
      subscription: { findMany: async () => [] },
      aiModel: {
        findUniqueOrThrow: async () => ({
          id: holdState.modelId,
          provider: "deepgram",
          model: "nova-3",
        }),
      },
      modelPriceVersion: {
        findFirst: async () => ({
          id: holdState.modelPriceVersionId,
          items: [
            {
              meter: "audio_seconds",
              unitNanos: 1_000_000n, // $0.001/sec
              per: 1n,
              minBillableUnits: null,
              tier: null,
            },
          ],
        }),
      },
      creditRateVersion: {
        findFirst: async () => ({
          id: holdState.creditRateVersionId,
          creditValueMicros: 10_000n, // 1 credit = $0.01 (1000 milli = $0.01)
        }),
      },
      markupPolicyVersion: {
        findFirst: async () => ({
          id: holdState.markupPolicyVersionId,
          tiers: [{ fromCostNanos: "0", multiplierBps: 10000 }],
          minChargeMilli: null,
        }),
      },
      $queryRaw: async () => [],
    };
    return {
      db: {
        $transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx),
      },
      updatedWallets,
      updatedHolds,
    };
  };

  // 20 sec * $0.001 = $0.02 -> 2000 milli (delta = 1000 milli)
  const ok = makeDb(5000n, 1000n);
  const okService = new WalletService(ok.db as never);
  await okService.extendHold(
    "0193a000-0000-7000-8000-000000000001",
    "0193a000-0000-7000-8000-000000000999",
    300,
    { audio_seconds: "20" },
  );
  expect(ok.updatedWallets).toEqual([
    { heldMilli: { increment: 1000n }, version: { increment: 1 } },
  ]);
  expect(ok.updatedHolds[0]).toEqual(
    expect.objectContaining({
      amountMilli: 2000n,
      estimatedCostNanos: 20_000_000n,
    }),
  );

  // Insufficient balance: only 500 milli free, need 1000 milli delta
  const low = makeDb(1500n, 1000n);
  const lowService = new WalletService(low.db as never);
  await expect(
    lowService.extendHold(
      "0193a000-0000-7000-8000-000000000001",
      "0193a000-0000-7000-8000-000000000999",
      300,
      { audio_seconds: "20" },
    ),
  ).rejects.toMatchObject({ status: 402 });
  expect(low.updatedWallets).toHaveLength(0);
});

test("modelCost includes cache_write_tokens when evaluating context tier thresholds", () => {
  const items = [
    {
      meter: "input_tokens",
      unitNanos: 1_000n,
      per: 1_000n,
      minBillableUnits: null,
      tier: null,
    },
    {
      meter: "input_tokens",
      unitNanos: 2_000n,
      per: 1_000n,
      minBillableUnits: null,
      tier: { fromContextTokens: 200_000 },
    },
  ];
  // 150k input + 60k cache_write = 210k >= 200k => higher tier applies (2000/1000)
  expect(
    modelCost(items, {
      input_tokens: "150000",
      cache_write_tokens: "60000",
    }),
  ).toBe(420_000n);
});

test("priceUsage handles minChargeMilli, tiered markup, and provider cost errors", async () => {
  const { priceUsage } = await import("../../apps/api/src/metering.js");
  const makeTx = (opts: {
    provider: string;
    price?: unknown;
    rate?: unknown;
    markup?: unknown;
  }) =>
    ({
      aiModel: {
        findUniqueOrThrow: async () => ({
          id: "m1",
          provider: opts.provider,
          model: "test-model",
        }),
      },
      modelPriceVersion: { findFirst: async () => opts.price },
      creditRateVersion: { findFirst: async () => opts.rate },
      markupPolicyVersion: { findFirst: async () => opts.markup },
    }) as never;

  const basePrice = {
    id: "p1",
    items: [
      {
        meter: "input_tokens",
        unitNanos: 1_000n,
        per: 1_000n,
        minBillableUnits: null,
        tier: null,
      },
    ],
  };
  const baseRate = { id: "r1", creditValueMicros: 1_000n };
  const baseMarkup = {
    id: "mk1",
    tiers: [
      { fromCostNanos: "0", multiplierBps: 10000 },
      { fromCostNanos: "5000", multiplierBps: 20000 },
    ],
    minChargeMilli: 50n,
  };

  // cost=0 => minChargeMilli is NOT applied
  const zeroRes = await priceUsage(
    makeTx({
      provider: "google",
      price: basePrice,
      rate: baseRate,
      markup: baseMarkup,
    }),
    "prod",
    "m1",
    { input_tokens: "0" },
    new Date(),
  );
  expect(zeroRes.cost).toBe(0n);
  expect(zeroRes.credits).toBe(0n);

  // cost=1000 => computed=1 < minChargeMilli=50 => 50
  const minRes = await priceUsage(
    makeTx({
      provider: "google",
      price: basePrice,
      rate: baseRate,
      markup: baseMarkup,
    }),
    "prod",
    "m1",
    { input_tokens: "1000" },
    new Date(),
  );
  expect(minRes.cost).toBe(1_000n);
  expect(minRes.credits).toBe(50n);

  // cost=100_000 >= 5_000 => 2x markup tier => ceil(100_000 * 20_000 / 10_000_000) = 200
  const tierRes = await priceUsage(
    makeTx({
      provider: "google",
      price: basePrice,
      rate: baseRate,
      markup: baseMarkup,
    }),
    "prod",
    "m1",
    { input_tokens: "100000" },
    new Date(),
  );
  expect(tierRes.credits).toBe(200n);

  await expect(
    priceUsage(
      makeTx({
        provider: "google",
        price: null,
        rate: baseRate,
        markup: baseMarkup,
      }),
      "prod",
      "m1",
      { input_tokens: "1" },
      new Date(),
    ),
  ).rejects.toMatchObject({ response: { code: "PRICING_UNAVAILABLE" } });

  await expect(
    priceUsage(
      makeTx({
        provider: "google",
        price: basePrice,
        rate: baseRate,
        markup: baseMarkup,
      }),
      "prod",
      "m1",
      { input_tokens: "1" },
      new Date(),
      undefined,
      "1000",
    ),
  ).rejects.toMatchObject({ response: { code: "INVALID_PROVIDER_COST" } });

  await expect(
    priceUsage(
      makeTx({
        provider: "openrouter",
        price: basePrice,
        rate: baseRate,
        markup: baseMarkup,
      }),
      "prod",
      "m1",
      { input_tokens: "1" },
      new Date(),
      {
        modelPriceVersionId: "p1",
        creditRateVersionId: "r1",
        markupPolicyVersionId: "mk1",
      },
      undefined,
    ),
  ).rejects.toMatchObject({ response: { code: "MISSING_PROVIDER_COST" } });
});

test("prices attributes by specificity and rejects an ambiguous match", () => {
  const base = {
    meter: "video_seconds",
    unitNanos: 10n,
    per: 1n,
    minBillableUnits: null,
    tier: null,
  };
  const atResolution = {
    ...base,
    unitNanos: 15n,
    tier: { type: "attributes", attributes: { resolution: "1080p" } },
  };
  const withAudio = {
    ...base,
    unitNanos: 20n,
    tier: { type: "attributes", attributes: { with_audio: true } },
  };
  const both = {
    ...base,
    unitNanos: 25n,
    tier: {
      type: "attributes",
      attributes: { resolution: "1080p", with_audio: true },
    },
  };
  const meters = { video_seconds: "2" };
  expect(
    modelCost([base, atResolution, withAudio, both], meters, {
      resolution: "1080p",
      with_audio: true,
    }),
  ).toBe(50n);
  expect(
    modelCost([base, atResolution, both], meters, {
      resolution: "1080p",
      with_audio: false,
    }),
  ).toBe(30n);
  expect(modelCost([base, atResolution], meters)).toBe(20n);
  expect(() =>
    modelCost([base, atResolution, withAudio], meters, {
      resolution: "1080p",
      with_audio: true,
    }),
  ).toThrow();
});

test("prices separate usage dimensions and rounds combined quantities to billing blocks", () => {
  const base = {
    meter: "video_seconds",
    unitNanos: 2n,
    per: 1n,
    tier: null,
    minBillableUnits: 3n,
    billingIncrement: 5n,
  };
  const premium = {
    ...base,
    unitNanos: 4n,
    tier: { type: "attributes", attributes: { resolution: "1080p" } },
  };
  expect(
    itemizedCost(
      [base, premium],
      [
        { meter: "video_seconds", quantity: "3" },
        { meter: "video_seconds", quantity: "3" },
        {
          meter: "video_seconds",
          quantity: "2",
          dimensions: { resolution: "1080p" },
        },
      ],
    ),
  ).toBe(40n);
});

test("validates price coverage and duplicate selectors before publication", () => {
  const model = { provider: "google", kind: "llm", variant: "standard" };
  const input = {
    meter: "input_tokens",
    unitNanos: 1n,
    per: 1n,
    tier: null,
    minBillableUnits: null,
  };
  const output = { ...input, meter: "output_tokens" };
  expect(() => validateModelPrice(model, [input])).toThrow();
  expect(() => validateModelPrice(model, [input, output, output])).toThrow();
  expect(() => validateModelPrice(model, [input, output])).not.toThrow();
});

test("explicit model capabilities can narrow supported gateway operations", () => {
  const model = {
    provider: "openai",
    kind: "llm",
    variant: "standard",
    capabilities: { gatewayOperations: ["text.stream"] },
  };
  expect(supportsAiOperation(model, "text.generate")).toBe(false);
  expect(supportsAiOperation(model, "text.stream")).toBe(true);
  expect(supportsAiOperation(model, "image.generate")).toBe(false);
});

test("splits inclusive reasoning counts in OpenAI and Anthropic usage", () => {
  expect(
    providerUsage("openai", {
      prompt_tokens: 10,
      completion_tokens: 8,
      completion_tokens_details: { reasoning_tokens: 5 },
    }).meters,
  ).toEqual({ input_tokens: "10", output_tokens: "3", reasoning_tokens: "5" });
  expect(
    providerUsage("anthropic", {
      input_tokens: 10,
      output_tokens: 8,
      output_tokens_details: { thinking_tokens: 5 },
    }).meters,
  ).toEqual({ input_tokens: "10", output_tokens: "3", reasoning_tokens: "5" });
});
