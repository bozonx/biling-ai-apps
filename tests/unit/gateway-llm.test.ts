import nock from "nock";
import {
  estimateOpenAiInputTokens,
  formatOpenAiUsage,
  mapFinishReason,
  openAiChatRequestSchema,
  toAiToolChoice,
  toAiTools,
  toModelMessages,
  toProviderOptions,
} from "../../apps/gateway/src/openai-chat.js";
import {
  inspectProviderResponse,
  providerUsage,
  tokenUsageToMetered,
} from "../../apps/gateway/src/provider-usage.js";
import { executeLlm, streamLlm } from "../../apps/gateway/src/generation.js";

afterEach(() => {
  nock.cleanAll();
});

test("converts OpenAI messages with system, images, tool_calls, and tool results", () => {
  const parsed = openAiChatRequestSchema.parse({
    model: "google/gemini-2.5-flash",
    messages: [
      { role: "system", content: "You are concise." },
      {
        role: "user",
        content: [
          { type: "text", text: "Describe this" },
          {
            type: "image_url",
            image_url: { url: "data:image/png;base64,iVBORw0KGgo=" },
          },
        ],
      },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "call_1",
            type: "function",
            function: { name: "read_file", arguments: '{"path":"a.txt"}' },
          },
        ],
      },
      {
        role: "tool",
        tool_call_id: "call_1",
        content: "file contents",
      },
    ],
    tools: [
      {
        type: "function",
        function: {
          name: "read_file",
          description: "Read a local file",
          parameters: {
            type: "object",
            properties: { path: { type: "string" } },
            required: ["path"],
          },
        },
      },
    ],
    tool_choice: { type: "function", function: { name: "read_file" } },
    thinking: { type: "enabled" },
  });

  const { system, messages, hasImages } = toModelMessages(parsed.messages);
  expect(system).toBe("You are concise.");
  expect(hasImages).toBe(true);
  expect(messages).toHaveLength(3);
  expect(messages[1]).toEqual({
    role: "assistant",
    content: [
      {
        type: "tool-call",
        toolCallId: "call_1",
        toolName: "read_file",
        input: { path: "a.txt" },
      },
    ],
  });
  expect(messages[2]).toEqual({
    role: "tool",
    content: [
      {
        type: "tool-result",
        toolCallId: "call_1",
        toolName: "read_file",
        output: { type: "text", value: "file contents" },
      },
    ],
  });

  const tools = toAiTools(parsed.tools);
  expect(tools && Object.keys(tools)).toEqual(["read_file"]);
  expect(toAiToolChoice(parsed.tool_choice)).toEqual({
    type: "tool",
    toolName: "read_file",
  });
  expect(toProviderOptions("deepseek", parsed)).toEqual({
    deepseek: { thinking: { type: "enabled" } },
  });
  expect(estimateOpenAiInputTokens(parsed)).toBeGreaterThan(1024);
  expect(mapFinishReason("tool-calls")).toBe("tool_calls");
  expect(
    formatOpenAiUsage({
      input_tokens: "10",
      cached_input_tokens: "5",
      output_tokens: "3",
      reasoning_tokens: "1",
    }),
  ).toEqual({
    prompt_tokens: 15,
    completion_tokens: 4,
    completion_tokens_details: { reasoning_tokens: 1 },
    total_tokens: 19,
    prompt_tokens_details: { cached_tokens: 5 },
  });
});

test("normalizes DeepSeek cache hits and SSE merged usage", async () => {
  expect(
    providerUsage("deepseek", {
      prompt_tokens: 100,
      completion_tokens: 20,
      prompt_cache_hit_tokens: 40,
    }).meters,
  ).toEqual({
    input_tokens: "60",
    cached_input_tokens: "40",
    output_tokens: "20",
  });

  expect(
    tokenUsageToMetered("google", {
      inputTokens: 50,
      outputTokens: 12,
      cachedInputTokens: 10,
      reasoningTokens: 4,
    }).meters,
  ).toEqual({
    input_tokens: "40",
    output_tokens: "8",
    reasoning_tokens: "4",
    cached_input_tokens: "10",
  });

  const encoder = new TextEncoder();
  const sseChunks = [
    'data: {"type":"message_start","message":{"usage":{"input_tokens":20,"cache_read_input_tokens":5}}}\n\n',
    'data: {"type":"message_delta","us',
    'age":{"output_tokens":7}}\n\n',
    "data: [DONE]\n\n",
  ];
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of sseChunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  let captured: Record<string, unknown> | undefined;
  const inspected = await inspectProviderResponse(
    new Response(body, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    }),
    (raw) => {
      captured = raw;
    },
  );
  // Drain the wrapped stream so flush() runs
  await inspected.text();
  expect(captured).toEqual({
    input_tokens: 20,
    cache_read_input_tokens: 5,
    output_tokens: 7,
  });
  expect(providerUsage("anthropic", captured!).meters).toEqual({
    input_tokens: "20",
    output_tokens: "7",
    cached_input_tokens: "5",
  });
});

test("settles observed OpenRouter usage when the SSE connection aborts", async () => {
  const abort = new AbortController();
  let upstream!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      upstream = controller;
      controller.enqueue(
        new TextEncoder().encode(
          'data: {"id":"gen-1","model":"test/model","choices":[{"index":0,"delta":{"content":"Hi"},"finish_reason":null}],"usage":{"prompt_tokens":12,"completion_tokens":4,"cost":0.000025}}\n\n',
        ),
      );
    },
  });
  const captured: unknown[] = [];
  const providerIds: string[] = [];
  const gen = streamLlm(
    {
      provider: "openrouter",
      model: "test/model",
      kind: "llm",
      variant: "standard",
    },
    {
      messages: [{ role: "user", content: "Hi" }],
      abortSignal: abort.signal,
      onProviderId: (id) => providerIds.push(id),
    },
    { openrouter: "test-key" },
    async () =>
      new Response(body, { headers: { "content-type": "text/event-stream" } }),
    async (usage) => {
      captured.push(usage);
    },
  );
  const consume = async () => {
    for await (const part of gen) {
      if (part.type === "text-delta") {
        abort.abort();
        upstream.error(abort.signal.reason);
      }
    }
  };

  await expect(consume()).rejects.toThrow();
  expect(providerIds).toEqual(["gen-1"]);
  expect(captured).toEqual([
    expect.objectContaining({
      status: "partial",
      providerCostNanos: "25000",
      meters: { input_tokens: "12", output_tokens: "4" },
    }),
  ]);
});

test("streams OpenRouter SSE chunks and captures actual usage.cost", async () => {
  const sseBody = [
    'data: {"id":"gen-1","object":"chat.completion.chunk","created":1,"model":"test/model","choices":[{"index":0,"delta":{"role":"assistant","content":"Hel"},"finish_reason":null}]}\n\n',
    'data: {"id":"gen-1","object":"chat.completion.chunk","created":1,"model":"test/model","choices":[{"index":0,"delta":{"content":"lo"},"finish_reason":"stop"}]}\n\n',
    'data: {"id":"gen-1","object":"chat.completion.chunk","created":1,"model":"test/model","choices":[],"usage":{"prompt_tokens":12,"completion_tokens":4,"total_tokens":16,"cost":0.000025}}\n\n',
    "data: [DONE]\n\n",
  ].join("");

  let capturedBody: Record<string, unknown> | undefined;
  const scope = nock("https://openrouter.ai")
    .post("/api/v1/chat/completions", (body: Record<string, unknown>) => {
      capturedBody = body;
      return true;
    })
    .reply(200, sseBody, { "content-type": "text/event-stream" });

  const captured: unknown[] = [];
  const deltas: string[] = [];
  const gen = streamLlm(
    {
      provider: "openrouter",
      model: "test/model",
      kind: "llm",
      variant: "standard",
    },
    { messages: [{ role: "user", content: "Hi" }], maxOutputTokens: 50 },
    { openrouter: "test-key" },
    fetch,
    async (usage) => {
      captured.push(usage);
    },
  );

  let finalUsage;
  while (true) {
    const next = await gen.next();
    if (next.done) {
      finalUsage = next.value;
      break;
    }
    if (next.value.type === "text-delta") deltas.push(next.value.text);
  }

  expect(deltas.join("")).toBe("Hello");
  expect(captured).toHaveLength(1);
  expect(finalUsage?.providerCostNanos).toBe("25000");
  expect(finalUsage?.meters).toEqual({
    input_tokens: "12",
    output_tokens: "4",
  });
  expect(capturedBody?.usage).toEqual({ include: true });
  expect(capturedBody?.stream_options).toEqual({ include_usage: true });
  expect(scope.isDone()).toBe(true);
});

test("sends usage include flag on non-streaming OpenRouter requests", async () => {
  let capturedBody: Record<string, unknown> | undefined;
  const scope = nock("https://openrouter.ai")
    .post("/api/v1/chat/completions", (body: Record<string, unknown>) => {
      capturedBody = body;
      return true;
    })
    .reply(200, {
      id: "gen-2",
      object: "chat.completion",
      created: 1,
      model: "test/model",
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: "Pong" },
          finish_reason: "stop",
        },
      ],
      usage: {
        prompt_tokens: 10,
        completion_tokens: 5,
        total_tokens: 15,
        cost: 0.000012,
      },
    });

  const result = await executeLlm(
    {
      provider: "openrouter",
      model: "test/model",
      kind: "llm",
      variant: "standard",
    },
    { messages: [{ role: "user", content: "Ping" }], maxOutputTokens: 20 },
    { openrouter: "test-key" },
  );

  expect(result.text).toBe("Pong");
  expect(result.usage.providerCostNanos).toBe("12000");
  expect(capturedBody?.usage).toEqual({ include: true });
  expect(scope.isDone()).toBe(true);
});

test("executes non-streaming tool calls and returns them without executing", async () => {
  const scope = nock("https://api.openai.com")
    .post("/v1/responses")
    .reply(200, {
      id: "resp_1",
      object: "response",
      created_at: 1,
      status: "completed",
      model: "gpt-4o-mini",
      output: [
        {
          id: "fc_1",
          type: "function_call",
          call_id: "call_abc",
          name: "lookup",
          arguments: '{"q":"billing"}',
          status: "completed",
        },
      ],
      usage: {
        input_tokens: 15,
        output_tokens: 8,
        total_tokens: 23,
      },
    });

  const tools = toAiTools([
    {
      type: "function",
      function: {
        name: "lookup",
        description: "Search docs",
        parameters: {
          type: "object",
          properties: { q: { type: "string" } },
          required: ["q"],
        },
      },
    },
  ]);

  const result = await executeLlm(
    {
      provider: "openai",
      model: "gpt-4o-mini",
      kind: "llm",
      variant: "standard",
    },
    {
      messages: [{ role: "user", content: "Search billing" }],
      tools,
      maxOutputTokens: 100,
    },
    { openai: "test-key" },
  );

  expect(result.finishReason).toBe("tool-calls");
  expect(result.toolCalls).toEqual([
    { toolCallId: "call_abc", toolName: "lookup", args: { q: "billing" } },
  ]);
  expect(result.usage.meters).toEqual({
    input_tokens: "15",
    output_tokens: "8",
  });
  expect(scope.isDone()).toBe(true);
});

test("executes Groq via OpenAI-compatible chat completions endpoint", async () => {
  const scope = nock("https://api.groq.com")
    .post("/openai/v1/chat/completions")
    .reply(200, {
      id: "chatcmpl-groq-1",
      object: "chat.completion",
      created: 1,
      model: "llama-3.3-70b-versatile",
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: "Fast reply" },
          finish_reason: "stop",
        },
      ],
      usage: {
        prompt_tokens: 9,
        completion_tokens: 2,
        total_tokens: 11,
      },
    });

  const result = await executeLlm(
    {
      provider: "groq",
      model: "llama-3.3-70b-versatile",
      kind: "llm",
      variant: "standard",
    },
    {
      messages: [{ role: "user", content: "Ping" }],
      maxOutputTokens: 20,
    },
    { groq: "test-groq-key" },
  );

  expect(result.text).toBe("Fast reply");
  expect(result.usage.meters).toEqual({
    input_tokens: "9",
    output_tokens: "2",
  });
  expect(scope.isDone()).toBe(true);
});

test("streams Google Gemini SSE chunks and meters thoughtsTokenCount + cachedContentTokenCount", async () => {
  const sseBody = [
    `data: ${JSON.stringify({
      candidates: [
        {
          content: { role: "model", parts: [{ text: "Hel" }] },
          index: 0,
        },
      ],
    })}\n\n`,
    `data: ${JSON.stringify({
      candidates: [
        {
          content: { role: "model", parts: [{ text: "lo!" }] },
          finishReason: "STOP",
          index: 0,
        },
      ],
      usageMetadata: {
        promptTokenCount: 25,
        cachedContentTokenCount: 5,
        candidatesTokenCount: 10,
        thoughtsTokenCount: 7,
        totalTokenCount: 42,
      },
    })}\n\n`,
  ].join("");

  const scope = nock("https://generativelanguage.googleapis.com")
    .post(/\/v1beta\/models\/gemini-2\.5-flash:streamGenerateContent/)
    .query(true)
    .reply(200, sseBody, { "content-type": "text/event-stream" });

  const captured: unknown[] = [];
  const deltas: string[] = [];
  const gen = streamLlm(
    {
      provider: "google",
      model: "gemini-2.5-flash",
      kind: "llm",
      variant: "standard",
    },
    { messages: [{ role: "user", content: "Hi" }], maxOutputTokens: 50 },
    { google: "test-google-key" },
    fetch,
    async (usage) => {
      captured.push(usage);
    },
  );

  let finalUsage;
  while (true) {
    const next = await gen.next();
    if (next.done) {
      finalUsage = next.value;
      break;
    }
    if (next.value.type === "text-delta") deltas.push(next.value.text);
  }

  expect(deltas.join("")).toBe("Hello!");
  expect(captured).toHaveLength(1);
  expect(finalUsage?.meters).toEqual({
    input_tokens: "20",
    cached_input_tokens: "5",
    output_tokens: "10",
    reasoning_tokens: "7",
  });
  expect(scope.isDone()).toBe(true);
});
