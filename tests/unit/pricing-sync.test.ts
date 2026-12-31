import {
  PricingSyncService,
  computePricingSyncDiff,
  parseLiteLlmDump,
  parseOpenRouterDump,
  type ExistingModelForDiff,
} from "../../apps/api/src/pricing-sync.js";

function makeExisting(
  overrides: Partial<ExistingModelForDiff> & {
    id: string;
    provider: string;
    model: string;
  },
): ExistingModelForDiff {
  return {
    variant: "standard",
    kind: "llm",
    status: "active",
    displayName: null,
    contextWindowTokens: null,
    maxOutputTokens: null,
    canUseImages: false,
    canUseAudio: false,
    canUseVideo: false,
    canUsePdf: false,
    canUseTools: false,
    supportsReasoning: false,
    supportsStructuredOutput: false,
    supportsWebSearch: false,
    supportsDiarization: false,
    priceVersions: [],
    ...overrides,
  };
}

describe("parseLiteLlmDump", () => {
  it("maps supported providers, strips prefixes, extracts prices and metadata", () => {
    const raw = {
      sample_spec: { litellm_provider: "openai", mode: "chat" },
      "openai/gpt-4o": {
        litellm_provider: "openai",
        mode: "chat",
        input_cost_per_token: 0.0000025,
        output_cost_per_token: 0.00001,
        cache_read_input_token_cost: 0.00000125,
        max_input_tokens: 128000,
        max_output_tokens: 16384,
        supports_vision: true,
        supports_function_calling: true,
      },
      "gemini/gemini-2.5-pro": {
        litellm_provider: "gemini",
        mode: "chat",
        input_cost_per_token: 0.00000125,
        output_cost_per_token: 0.00001,
        supports_reasoning: true,
      },
      "openrouter/openai/gpt-4o": {
        litellm_provider: "openrouter",
        mode: "chat",
        input_cost_per_token: 0.0000025,
        output_cost_per_token: 0.00001,
      },
      "vertex_ai/gemini-2.5-pro": {
        litellm_provider: "vertex_ai",
        mode: "chat",
        input_cost_per_token: 0.00000125,
      },
      "ft:gpt-4o:my-org": {
        litellm_provider: "openai",
        mode: "chat",
        input_cost_per_token: 0.000005,
      },
      "anthropic/claude-no-price": {
        litellm_provider: "anthropic",
        mode: "chat",
      },
    };

    const parsed = parseLiteLlmDump(raw);
    expect(parsed).toHaveLength(2);

    const gpt4o = parsed.find((m) => m.model === "gpt-4o");
    expect(gpt4o).toBeDefined();
    expect(gpt4o?.provider).toBe("openai");
    expect(gpt4o?.kind).toBe("llm");
    expect(gpt4o?.canUseImages).toBe(true);
    expect(gpt4o?.canUseTools).toBe(true);
    expect(gpt4o?.contextWindowTokens).toBe(128000);
    expect(gpt4o?.maxOutputTokens).toBe(16384);
    expect(gpt4o?.items).toEqual([
      { meter: "input_tokens", unitNanos: "2500000000", per: "1000000" },
      { meter: "output_tokens", unitNanos: "10000000000", per: "1000000" },
      {
        meter: "cached_input_tokens",
        unitNanos: "1250000000",
        per: "1000000",
      },
    ]);

    const gemini = parsed.find((m) => m.model === "gemini-2.5-pro");
    expect(gemini?.provider).toBe("google");
    expect(gemini?.supportsReasoning).toBe(true);
  });
});

describe("parseOpenRouterDump", () => {
  it("parses valid models and skips negative dynamic pricing", () => {
    const raw = {
      data: [
        {
          id: "anthropic/claude-sonnet-4",
          name: "Claude Sonnet 4",
          context_length: 200000,
          top_provider: { max_completion_tokens: 64000 },
          architecture: { input_modalities: ["text", "image"] },
          supported_parameters: ["tools", "reasoning"],
          pricing: {
            prompt: "0.000003",
            completion: "0.000015",
            input_cache_read: "0.0000003",
          },
        },
        {
          id: "openrouter/auto",
          name: "Auto Router",
          pricing: {
            prompt: "-1",
            completion: "-1",
          },
        },
      ],
    };

    const parsed = parseOpenRouterDump(raw);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({
      provider: "openrouter",
      model: "anthropic/claude-sonnet-4",
      kind: "llm",
      displayName: "Claude Sonnet 4",
      contextWindowTokens: 200000,
      maxOutputTokens: 64000,
      canUseImages: true,
      canUseTools: true,
      supportsReasoning: true,
    });
    expect(parsed[0]?.items).toEqual([
      { meter: "input_tokens", unitNanos: "3000000000", per: "1000000" },
      { meter: "output_tokens", unitNanos: "15000000000", per: "1000000" },
      { meter: "cached_input_tokens", unitNanos: "300000000", per: "1000000" },
    ]);
  });
});

describe("computePricingSyncDiff", () => {
  const now = new Date("2026-06-01T12:00:00.000Z");

  it("classifies new, price_changed, up_to_date (across different per), deprecated and preserves uncovered providers", () => {
    const external = [
      {
        provider: "openai",
        model: "gpt-4o",
        variant: "standard",
        kind: "llm" as const,
        displayName: null,
        contextWindowTokens: 128000,
        maxOutputTokens: 16384,
        canUseImages: true,
        canUseAudio: false,
        canUseVideo: false,
        canUsePdf: false,
        canUseTools: true,
        supportsReasoning: false,
        supportsStructuredOutput: false,
        supportsWebSearch: false,
        supportsDiarization: false,
        deprecationDate: null,
        items: [
          { meter: "input_tokens", unitNanos: "2500000000", per: "1000000" },
          { meter: "output_tokens", unitNanos: "10000000000", per: "1000000" },
        ],
      },
      {
        provider: "openai",
        model: "gpt-4.1",
        variant: "standard",
        kind: "llm" as const,
        displayName: null,
        contextWindowTokens: 1000000,
        maxOutputTokens: 32768,
        canUseImages: true,
        canUseAudio: false,
        canUseVideo: false,
        canUsePdf: false,
        canUseTools: true,
        supportsReasoning: false,
        supportsStructuredOutput: false,
        supportsWebSearch: false,
        supportsDiarization: false,
        deprecationDate: null,
        items: [
          { meter: "input_tokens", unitNanos: "2000000000", per: "1000000" },
          { meter: "output_tokens", unitNanos: "8000000000", per: "1000000" },
        ],
      },
      {
        provider: "openai",
        model: "gpt-4.1-mini",
        variant: "standard",
        kind: "llm" as const,
        displayName: null,
        contextWindowTokens: 1000000,
        maxOutputTokens: 32768,
        canUseImages: true,
        canUseAudio: false,
        canUseVideo: false,
        canUsePdf: false,
        canUseTools: true,
        supportsReasoning: false,
        supportsStructuredOutput: false,
        supportsWebSearch: false,
        supportsDiarization: false,
        deprecationDate: null,
        items: [
          { meter: "input_tokens", unitNanos: "400000000", per: "1000000" },
        ],
      },
      {
        provider: "openai",
        model: "gpt-old-date",
        variant: "standard",
        kind: "llm" as const,
        displayName: null,
        contextWindowTokens: null,
        maxOutputTokens: null,
        canUseImages: false,
        canUseAudio: false,
        canUseVideo: false,
        canUsePdf: false,
        canUseTools: false,
        supportsReasoning: false,
        supportsStructuredOutput: false,
        supportsWebSearch: false,
        supportsDiarization: false,
        deprecationDate: "2026-01-15",
        items: [
          { meter: "input_tokens", unitNanos: "5000000000", per: "1000000" },
        ],
      },
    ];

    const existing: ExistingModelForDiff[] = [
      // Same price represented with per = 1000
      makeExisting({
        id: "0193a000-0000-7000-8000-000000000001",
        provider: "openai",
        model: "gpt-4o",
        priceVersions: [
          {
            version: 1,
            effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
            publishedAt: new Date("2026-01-01T00:00:00.000Z"),
            items: [
              {
                meter: "input_tokens",
                unitNanos: 2500000n,
                per: 1000n,
                tier: null,
                minBillableUnits: null,
              },
              {
                meter: "output_tokens",
                unitNanos: 10000000n,
                per: 1000n,
                tier: null,
                minBillableUnits: null,
              },
            ],
          },
        ],
      }),
      // Price changed
      makeExisting({
        id: "0193a000-0000-7000-8000-000000000002",
        provider: "openai",
        model: "gpt-4.1",
        priceVersions: [
          {
            version: 1,
            effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
            publishedAt: new Date("2026-01-01T00:00:00.000Z"),
            items: [
              {
                meter: "input_tokens",
                unitNanos: 3000000000n,
                per: 1000000n,
                tier: null,
                minBillableUnits: null,
              },
              {
                meter: "output_tokens",
                unitNanos: 12000000000n,
                per: 1000000n,
                tier: null,
                minBillableUnits: null,
              },
            ],
          },
        ],
      }),
      // Past deprecation_date
      makeExisting({
        id: "0193a000-0000-7000-8000-000000000003",
        provider: "openai",
        model: "gpt-old-date",
      }),
      // Missing from covered provider (openai)
      makeExisting({
        id: "0193a000-0000-7000-8000-000000000004",
        provider: "openai",
        model: "gpt-removed",
      }),
      // Uncovered provider (deepl) — must NOT be marked deprecated
      makeExisting({
        id: "0193a000-0000-7000-8000-000000000005",
        provider: "deepl",
        model: "deepl-standard",
        kind: "mt",
      }),
    ];

    const diff = computePricingSyncDiff("litellm", external, existing, now);

    expect(diff.coveredProviders).toEqual(["openai"]);
    expect(diff.uncoveredProviders).toContain("deepl");
    expect(diff.uncoveredProviders).toContain("elevenlabs");
    expect(diff.uncoveredProviders).not.toContain("openrouter");

    expect(diff.counts).toEqual({
      new: 1,
      priceChanged: 1,
      upToDate: 1,
      deprecated: 2,
    });

    const byModel = new Map(diff.entries.map((e) => [e.model, e]));
    expect(byModel.get("gpt-4o")?.status).toBe("up_to_date");
    expect(byModel.get("gpt-4.1")?.status).toBe("price_changed");
    expect(byModel.get("gpt-4.1-mini")?.status).toBe("new");
    expect(byModel.get("gpt-old-date")?.status).toBe("deprecated");
    expect(byModel.get("gpt-old-date")?.deprecationReason).toBe(
      "deprecation_date",
    );
    expect(byModel.get("gpt-removed")?.status).toBe("deprecated");
    expect(byModel.get("gpt-removed")?.deprecationReason).toBe(
      "missing_from_source",
    );
    expect(byModel.has("deepl-standard")).toBe(false);
  });

  it("skips already deprecated or disabled existing models present in source", () => {
    const now = new Date("2026-12-30T00:00:00.000Z");
    const external = parseLiteLlmDump({
      "openai/gpt-4o": {
        litellm_provider: "openai",
        mode: "chat",
        input_cost_per_token: 0.0000025,
        output_cost_per_token: 0.00001,
      },
      "openai/gpt-4.1": {
        litellm_provider: "openai",
        mode: "chat",
        input_cost_per_token: 0.000002,
        output_cost_per_token: 0.000008,
      },
    });

    const existing: ExistingModelForDiff[] = [
      makeExisting({
        id: "0193a000-0000-7000-8000-000000000010",
        provider: "openai",
        model: "gpt-4o",
        status: "deprecated",
      }),
      makeExisting({
        id: "0193a000-0000-7000-8000-000000000011",
        provider: "openai",
        model: "gpt-4.1",
        status: "disabled",
      }),
    ];

    const diff = computePricingSyncDiff("litellm", external, existing, now);
    expect(diff.entries).toHaveLength(0);
    expect(diff.counts).toEqual({
      new: 0,
      priceChanged: 0,
      upToDate: 0,
      deprecated: 0,
    });
  });
});

describe("PricingSyncService.apply", () => {
  it("creates price versions as draft before publishing and preserves tiered items", async () => {
    const events: Array<{ op: string; data: Record<string, unknown> }> = [];
    const existingModelId = "0193a000-0000-7000-8000-000000000099";

    const tx = {
      aiModel: {
        findUnique: async (args: { where: Record<string, unknown> }) => {
          if (args.where.id === existingModelId) {
            return {
              id: existingModelId,
              priceVersions: [
                {
                  version: 2,
                  effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
                  publishedAt: new Date("2026-01-01T00:00:00.000Z"),
                  items: [
                    {
                      meter: "input_tokens",
                      unitNanos: 2000000000n,
                      per: 1000000n,
                      tier: null,
                      minBillableUnits: null,
                    },
                    {
                      meter: "input_tokens",
                      unitNanos: 4000000000n,
                      per: 1000000n,
                      tier: { fromContextTokens: 200000 },
                      minBillableUnits: 100n,
                    },
                  ],
                },
              ],
            };
          }
          return null;
        },
        create: async () => ({ id: "0193a000-0000-7000-8000-000000000100" }),
        updateMany: async () => ({ count: 0 }),
      },
      modelPriceVersion: {
        create: async (args: { data: Record<string, unknown> }) => {
          const id = `pv-${events.length + 1}`;
          events.push({ op: "create", data: args.data });
          return { id };
        },
        update: async (args: { data: Record<string, unknown> }) => {
          events.push({ op: "update", data: args.data });
          return {};
        },
      },
      adminAuditLog: {
        create: async () => ({}),
      },
    };

    const mockDb = {
      $transaction: async <T>(fn: (client: typeof tx) => Promise<T>) => fn(tx),
    };

    const service = new PricingSyncService(mockDb as never);
    const result = await service.apply(
      {
        source: "litellm",
        createModels: [
          {
            provider: "openai",
            model: "gpt-new",
            variant: "standard",
            kind: "llm",
            items: [
              {
                meter: "input_tokens",
                unitNanos: "1000000000",
                per: "1000000",
              },
            ],
          },
        ],
        updatePrices: [
          {
            modelId: existingModelId,
            items: [
              {
                meter: "input_tokens",
                unitNanos: "3000000000",
                per: "1000000",
              },
            ],
          },
        ],
        deprecateModelIds: [],
      },
      "0193a000-0000-7000-8000-000000000001",
    );

    expect(result).toEqual({
      createdModels: 1,
      updatedPrices: 1,
      deprecatedModels: 0,
    });
    expect(events.map((e) => e.op)).toEqual([
      "create",
      "update",
      "create",
      "update",
    ]);

    // Both creates must be draft (publishedAt: null), followed by publish update
    expect(events[0]?.data.publishedAt).toBeNull();
    expect(events[1]?.data.publishedAt).toBeInstanceOf(Date);
    expect(events[2]?.data.publishedAt).toBeNull();
    expect(events[3]?.data.publishedAt).toBeInstanceOf(Date);

    // Update version increments and preserves tiered item
    expect(events[2]?.data.version).toBe(3);
    const updatedItems = (
      events[2]?.data.items as { create: Array<Record<string, unknown>> }
    ).create;
    expect(updatedItems).toHaveLength(2);
    expect(updatedItems[0]).toMatchObject({
      meter: "input_tokens",
      unitNanos: 3000000000n,
      per: 1000000n,
    });
    expect(updatedItems[1]).toMatchObject({
      meter: "input_tokens",
      unitNanos: 4000000000n,
      per: 1000000n,
      tier: { fromContextTokens: 200000 },
      minBillableUnits: 100n,
    });
  });
});

describe("STT minBillableUnits in pricing sync", () => {
  const now = new Date("2026-06-01T12:00:00.000Z");

  it("sets minBillableUnits=10 for Groq STT and omits it for Deepgram STT in parseLiteLlmDump", () => {
    const raw = {
      "groq/whisper-large-v3-turbo": {
        litellm_provider: "groq",
        mode: "audio_transcription",
        input_cost_per_second: 0.000011111,
      },
      "deepgram/nova-3": {
        litellm_provider: "deepgram",
        mode: "audio_transcription",
        input_cost_per_second: 0.000128334,
      },
    };

    const parsed = parseLiteLlmDump(raw);
    const groq = parsed.find((m) => m.provider === "groq");
    const deepgram = parsed.find((m) => m.provider === "deepgram");

    expect(groq?.items).toEqual([
      {
        meter: "audio_seconds",
        unitNanos: "11111",
        per: "1",
        minBillableUnits: "10",
      },
    ]);
    expect(deepgram?.items).toEqual([
      {
        meter: "audio_seconds",
        unitNanos: "128334",
        per: "1",
      },
    ]);
    expect(deepgram?.items[0]?.minBillableUnits).toBeUndefined();
  });

  it("flags Groq STT as price_changed when minBillableUnits is null and up_to_date when 10", () => {
    const external = parseLiteLlmDump({
      "groq/whisper-large-v3-turbo": {
        litellm_provider: "groq",
        mode: "audio_transcription",
        input_cost_per_second: 0.000011111,
      },
    });

    const missingMin = makeExisting({
      id: "0193a000-0000-7000-8000-000000000101",
      provider: "groq",
      model: "whisper-large-v3-turbo",
      kind: "stt",
      priceVersions: [
        {
          version: 1,
          effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
          publishedAt: new Date("2026-01-01T00:00:00.000Z"),
          items: [
            {
              meter: "audio_seconds",
              unitNanos: 11111n,
              per: 1n,
              tier: null,
              minBillableUnits: null,
            },
          ],
        },
      ],
    });

    const diffMissing = computePricingSyncDiff(
      "litellm",
      external,
      [missingMin],
      now,
    );
    expect(diffMissing.entries[0]?.status).toBe("price_changed");
    expect(diffMissing.entries[0]?.proposedItems[0]?.minBillableUnits).toBe(
      "10",
    );

    const matchingMin = makeExisting({
      id: "0193a000-0000-7000-8000-000000000102",
      provider: "groq",
      model: "whisper-large-v3-turbo",
      kind: "stt",
      priceVersions: [
        {
          version: 1,
          effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
          publishedAt: new Date("2026-01-01T00:00:00.000Z"),
          items: [
            {
              meter: "audio_seconds",
              unitNanos: 11111n,
              per: 1n,
              tier: null,
              minBillableUnits: 10n,
            },
          ],
        },
      ],
    });

    const diffMatching = computePricingSyncDiff(
      "litellm",
      external,
      [matchingMin],
      now,
    );
    expect(diffMatching.entries[0]?.status).toBe("up_to_date");
    expect(diffMatching.entries[0]?.proposedItems[0]?.minBillableUnits).toBe(
      "10",
    );
  });

  it("preserves manually configured minBillableUnits for Deepgram STT when source omits it", () => {
    const external = parseLiteLlmDump({
      "deepgram/nova-3": {
        litellm_provider: "deepgram",
        mode: "audio_transcription",
        input_cost_per_second: 0.000128334,
      },
    });

    const existing = makeExisting({
      id: "0193a000-0000-7000-8000-000000000103",
      provider: "deepgram",
      model: "nova-3",
      kind: "stt",
      priceVersions: [
        {
          version: 1,
          effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
          publishedAt: new Date("2026-01-01T00:00:00.000Z"),
          items: [
            {
              meter: "audio_seconds",
              unitNanos: 128334n,
              per: 1n,
              tier: null,
              minBillableUnits: 15n,
            },
          ],
        },
      ],
    });

    const diff = computePricingSyncDiff("litellm", external, [existing], now);
    expect(diff.entries[0]?.status).toBe("up_to_date");
    expect(diff.entries[0]?.proposedItems[0]?.minBillableUnits).toBe("15");
  });
});
