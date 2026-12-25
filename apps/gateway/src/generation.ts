import { createOpenAI } from "@ai-sdk/openai";
import {
  jsonSchema,
  type ModelMessage,
  type ToolChoice,
  type ToolSet,
} from "ai";
import {
  Catalog,
  createAiKit,
  type ProviderOptions,
  type StreamPart,
  type TokenUsage,
} from "@bozonx/ai-kit";
import type { z } from "zod";
import {
  inspectProviderResponse,
  providerUsage,
  tokenUsageToMetered,
  type MeteredUsagePayload,
} from "./provider-usage.js";

export class ProviderRejected extends Error {}

export const SUPPORTED_LLM_VARIANTS = new Set(["standard", "reasoning"]);

export type Route = {
  provider: string;
  model: string;
  kind: string;
  variant: string;
};

export interface LlmExecutionRequest {
  system?: string;
  messages: ModelMessage[];
  temperature?: number;
  maxOutputTokens?: number;
  tools?: ToolSet;
  toolChoice?: ToolChoice<ToolSet>;
  providerOptions?: ProviderOptions;
  hasImages?: boolean;
  responseFormat?:
    | { type: "text" }
    | { type: "json_object" }
    | {
        type: "json_schema";
        json_schema: {
          name?: string;
          description?: string;
          schema?: Record<string, unknown>;
        };
      };
  abortSignal?: AbortSignal;
}

export interface LlmExecutionResult {
  text: string;
  reasoning?: string;
  finishReason: string;
  toolCalls: Array<{
    toolCallId: string;
    toolName: string;
    args: unknown;
  }>;
  usage: MeteredUsagePayload;
}

function buildKit(
  route: Route,
  keys: Record<string, string | undefined>,
  transport: typeof fetch,
  options: {
    hasImages?: boolean;
    hasTools?: boolean;
    hasStructuredOutput?: boolean;
    onRejected: () => void;
    onRawUsage: (raw: Record<string, unknown>) => Promise<void>;
  },
) {
  if (route.kind !== "llm" || !SUPPORTED_LLM_VARIANTS.has(route.variant))
    throw new ProviderRejected("UNSUPPORTED_ROUTE");
  if (!keys[route.provider])
    throw new ProviderRejected("PROVIDER_NOT_CONFIGURED");

  const catalog = Catalog.fromObject({
    models: [
      {
        name: "selected",
        provider: route.provider,
        model: route.model,
        tier: "standard",
        contextSize: 1_000_000,
        maxOutputTokens: 65536,
        modalities: {
          input: options.hasImages ? ["text", "image"] : ["text"],
          output: ["text"],
        },
        capabilities: {
          tools: Boolean(options.hasTools),
          structuredOutput: Boolean(options.hasStructuredOutput),
          promptCaching: true,
        },
      },
    ],
    requirePricing: false,
    taskClasses: { chat: ["selected"] },
  });

  return createAiKit({
    catalog,
    providers: {
      groq: ({ apiKey, modelId, fetch: customFetch }) =>
        createOpenAI({
          apiKey,
          baseURL: "https://api.groq.com/openai/v1",
          ...(customFetch ? { fetch: customFetch } : {}),
        }).chat(modelId),
    },
    keys: {
      get: async (provider) => {
        const key = keys[provider];
        if (!key) throw new Error("PROVIDER_NOT_CONFIGURED");
        return key;
      },
    },
    retry: { maxRetriesPerCandidate: 0 },
    transport: {
      fetch: async (input, init) => {
        const response = await transport(input, init);
        if (!response.ok) {
          options.onRejected();
          return response;
        }
        return inspectProviderResponse(response, options.onRawUsage);
      },
    },
  });
}

export async function generate(
  route: Route,
  messages: { role: "user" | "assistant"; content: string }[],
  maxOutputTokens: number,
  keys: Record<string, string | undefined>,
  transport: typeof fetch = fetch,
  capture?: (usage: MeteredUsagePayload) => Promise<void>,
) {
  const result = await executeLlm(
    route,
    { messages, maxOutputTokens },
    keys,
    transport,
    capture,
  );
  return { response: { text: result.text }, usage: result.usage };
}

export async function executeLlm(
  route: Route,
  request: LlmExecutionRequest,
  keys: Record<string, string | undefined>,
  transport: typeof fetch = fetch,
  capture?: (usage: MeteredUsagePayload) => Promise<void>,
): Promise<LlmExecutionResult> {
  let rejected = false;
  let rawUsage: Record<string, unknown> | undefined;
  let capturedUsage: MeteredUsagePayload | undefined;

  const hasTools = Boolean(request.tools && Object.keys(request.tools).length);
  const schemaObj =
    request.responseFormat?.type === "json_schema"
      ? request.responseFormat.json_schema.schema
      : undefined;

  const kit = buildKit(route, keys, transport, {
    hasImages: request.hasImages,
    hasTools,
    hasStructuredOutput: Boolean(schemaObj),
    onRejected: () => {
      rejected = true;
    },
    onRawUsage: async (raw) => {
      rawUsage = raw;
      capturedUsage = providerUsage(route.provider, raw);
      if (capture) await capture(capturedUsage);
    },
  });

  const result = await kit
    .generate({
      policy: { taskClass: "chat", requestedModel: "selected" },
      ...(request.system ? { system: request.system } : {}),
      messages: request.messages,
      ...(request.temperature !== undefined
        ? { temperature: request.temperature }
        : {}),
      ...(request.maxOutputTokens !== undefined
        ? { maxOutputTokens: request.maxOutputTokens }
        : {}),
      ...(hasTools ? { tools: request.tools, maxSteps: 1 } : {}),
      ...(request.toolChoice ? { toolChoice: request.toolChoice } : {}),
      ...(request.providerOptions
        ? { providerOptions: request.providerOptions }
        : {}),
      ...(schemaObj
        ? {
            schema: jsonSchema(
              schemaObj as Parameters<typeof jsonSchema>[0],
            ) as unknown as z.ZodType<unknown>,
            ...(request.responseFormat?.type === "json_schema" &&
            request.responseFormat.json_schema.name
              ? { schemaName: request.responseFormat.json_schema.name }
              : {}),
            ...(request.responseFormat?.type === "json_schema" &&
            request.responseFormat.json_schema.description
              ? {
                  schemaDescription:
                    request.responseFormat.json_schema.description,
                }
              : {}),
          }
        : {}),
      ...(request.abortSignal ? { abortSignal: request.abortSignal } : {}),
    })
    .catch((error) => {
      if (rejected) throw new ProviderRejected("Provider rejected request");
      throw error;
    });

  let usage = capturedUsage;
  if (!usage && rawUsage) {
    usage = providerUsage(route.provider, rawUsage);
    if (capture) await capture(usage);
  }
  if (!usage) {
    if (route.provider === "openrouter") {
      throw new Error("MISSING_PROVIDER_USAGE");
    }
    if (result.usage.inputTokens === 0 && result.usage.outputTokens === 0) {
      throw new Error("MISSING_PROVIDER_USAGE");
    }
    usage = tokenUsageToMetered(route.provider, result.usage);
    if (capture) await capture(usage);
  }

  return {
    text: result.text,
    finishReason: result.finishReason,
    toolCalls: result.toolCalls.map((tc) => ({
      toolCallId: tc.toolCallId,
      toolName: tc.toolName,
      args: tc.args,
    })),
    usage,
  };
}

export async function* streamLlm(
  route: Route,
  request: LlmExecutionRequest,
  keys: Record<string, string | undefined>,
  transport: typeof fetch = fetch,
  capture?: (usage: MeteredUsagePayload) => Promise<void>,
): AsyncGenerator<StreamPart, MeteredUsagePayload, undefined> {
  let rejected = false;
  let rawUsage: Record<string, unknown> | undefined;
  let capturedUsage: MeteredUsagePayload | undefined;
  let sdkUsage: TokenUsage | undefined;

  const hasTools = Boolean(request.tools && Object.keys(request.tools).length);

  const kit = buildKit(route, keys, transport, {
    hasImages: request.hasImages,
    hasTools,
    hasStructuredOutput: false,
    onRejected: () => {
      rejected = true;
    },
    onRawUsage: async (raw) => {
      rawUsage = raw;
      capturedUsage = providerUsage(route.provider, raw);
      if (capture) await capture(capturedUsage);
    },
  });

  try {
    for await (const part of kit.stream({
      policy: { taskClass: "chat", requestedModel: "selected" },
      ...(request.system ? { system: request.system } : {}),
      messages: request.messages,
      ...(request.temperature !== undefined
        ? { temperature: request.temperature }
        : {}),
      ...(request.maxOutputTokens !== undefined
        ? { maxOutputTokens: request.maxOutputTokens }
        : {}),
      ...(hasTools ? { tools: request.tools, maxSteps: 1 } : {}),
      ...(request.toolChoice ? { toolChoice: request.toolChoice } : {}),
      ...(request.providerOptions
        ? { providerOptions: request.providerOptions }
        : {}),
      ...(request.abortSignal ? { abortSignal: request.abortSignal } : {}),
    })) {
      if (part.type === "usage") {
        sdkUsage = part.usage;
      }
      if (part.type === "error") {
        if (rejected) throw new ProviderRejected(part.message);
        throw new Error(part.message);
      }
      yield part;
    }
  } catch (error) {
    if (rejected && !(error instanceof ProviderRejected)) {
      throw new ProviderRejected("Provider rejected request");
    }
    throw error;
  }

  let usage = capturedUsage;
  if (!usage && rawUsage) {
    usage = providerUsage(route.provider, rawUsage);
    if (capture) await capture(usage);
  }
  if (!usage && sdkUsage && route.provider !== "openrouter") {
    usage = tokenUsageToMetered(route.provider, sdkUsage);
    if (capture) await capture(usage);
  }
  if (!usage) throw new Error("MISSING_PROVIDER_USAGE");
  return usage;
}
