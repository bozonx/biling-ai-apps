import { createProviderFactory } from "./llm-provider.js";
import { getAiProviderCostMode } from "@billing/contracts";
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
import {
  supportsAiOperation,
  type AiOperation,
  type ProviderCredentialConfig,
} from "@billing/contracts";
import type { z } from "zod";
import {
  inspectProviderResponse,
  providerUsage,
  tokenUsageToMetered,
  type MeteredUsagePayload,
} from "./provider-usage.js";

const NON_STREAM_TIMEOUT_MS = 120_000;
const STREAM_TIMEOUT_MS = 300_000;

function withTimeout(
  signal: AbortSignal | undefined,
  timeoutMs: number,
): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function extractReasoningText(
  responseMessages: ModelMessage[] | undefined,
): string | undefined {
  if (!Array.isArray(responseMessages)) return undefined;
  const parts: string[] = [];
  for (const msg of responseMessages) {
    if (msg.role !== "assistant" || !Array.isArray(msg.content)) continue;
    for (const part of msg.content) {
      if (
        part &&
        typeof part === "object" &&
        "type" in part &&
        part.type === "reasoning" &&
        "text" in part &&
        typeof part.text === "string"
      ) {
        parts.push(part.text);
      }
    }
  }
  const combined = parts.join("");
  return combined || undefined;
}

export class ProviderRejected extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "ProviderRejected";
  }
}

export type ProviderConfigsMap = Record<
  string,
  ProviderCredentialConfig | null | undefined
>;

export type AiModelTarget = {
  provider: string;
  model: string;
  kind: string;
  variant: string;
  capabilities?: unknown;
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
  onProviderId?: (id: string) => void;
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
  aiModel: AiModelTarget,
  keys: Record<string, string | undefined>,
  transport: typeof fetch,
  options: {
    operation: AiOperation;
    hasImages?: boolean;
    hasTools?: boolean;
    hasStructuredOutput?: boolean;
    providerConfigs?: ProviderConfigsMap;
    onRejected: (status?: number) => void;
    onProviderId?: (id: string) => void;
    onUsageSnapshot?: (raw: Record<string, unknown>) => void;
    onRawUsage: (raw: Record<string, unknown>) => Promise<void>;
  },
) {
  if (!supportsAiOperation(aiModel, options.operation))
    throw new ProviderRejected("UNSUPPORTED_MODEL");
  if (!keys[aiModel.provider])
    throw new ProviderRejected("PROVIDER_NOT_CONFIGURED");

  const catalog = Catalog.fromObject({
    models: [
      {
        name: "selected",
        provider: aiModel.provider,
        model: aiModel.model,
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

  const providerFactory = createProviderFactory(
    aiModel.provider,
    options.providerConfigs?.[aiModel.provider],
  );
  return createAiKit({
    catalog,
    providers: providerFactory ? { [aiModel.provider]: providerFactory } : {},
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
          options.onRejected(response.status);
          return response;
        }
        return inspectProviderResponse(
          response,
          options.onRawUsage,
          options.onUsageSnapshot,
          options.onProviderId,
        );
      },
    },
  });
}

export async function generate(
  aiModel: AiModelTarget,
  messages: { role: "user" | "assistant"; content: string }[],
  maxOutputTokens: number,
  keys: Record<string, string | undefined>,
  transport: typeof fetch = fetch,
  capture?: (usage: MeteredUsagePayload) => Promise<void>,
  providerConfigs?: ProviderConfigsMap,
) {
  const result = await executeLlm(
    aiModel,
    { messages, maxOutputTokens },
    keys,
    transport,
    capture,
    providerConfigs,
  );
  return { response: { text: result.text }, usage: result.usage };
}

export async function executeLlm(
  aiModel: AiModelTarget,
  request: LlmExecutionRequest,
  keys: Record<string, string | undefined>,
  transport: typeof fetch = fetch,
  capture?: (usage: MeteredUsagePayload) => Promise<void>,
  providerConfigs?: ProviderConfigsMap,
): Promise<LlmExecutionResult> {
  let rejected = false;
  let rejectedStatus: number | undefined;
  let rawUsage: Record<string, unknown> | undefined;
  let capturedUsage: MeteredUsagePayload | undefined;

  const hasTools = Boolean(request.tools && Object.keys(request.tools).length);
  const schemaObj =
    request.responseFormat?.type === "json_schema"
      ? request.responseFormat.json_schema.schema
      : undefined;

  const kit = buildKit(aiModel, keys, transport, {
    operation: "text.generate",
    hasImages: request.hasImages,
    hasTools,
    hasStructuredOutput: Boolean(schemaObj),
    providerConfigs,
    onProviderId: request.onProviderId,
    onRejected: (status) => {
      rejected = true;
      rejectedStatus = status;
    },
    onRawUsage: async (raw) => {
      rawUsage = raw;
      capturedUsage = providerUsage(aiModel.provider, raw);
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
      abortSignal: withTimeout(request.abortSignal, NON_STREAM_TIMEOUT_MS),
    })
    .catch((error) => {
      if (rejected)
        throw new ProviderRejected("Provider rejected request", rejectedStatus);
      throw error;
    });

  let usage = capturedUsage;
  if (!usage && rawUsage) {
    usage = providerUsage(aiModel.provider, rawUsage);
    if (capture) await capture(usage);
  }
  if (!usage) {
    if (getAiProviderCostMode(aiModel.provider) === "provider_cost") {
      throw new Error("MISSING_PROVIDER_USAGE");
    }
    if (result.usage.inputTokens === 0 && result.usage.outputTokens === 0) {
      throw new Error("MISSING_PROVIDER_USAGE");
    }
    usage = tokenUsageToMetered(aiModel.provider, result.usage);
    if (capture) await capture(usage);
  }

  const reasoning = extractReasoningText(result.responseMessages);
  return {
    text: result.text,
    ...(reasoning ? { reasoning } : {}),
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
  aiModel: AiModelTarget,
  request: LlmExecutionRequest,
  keys: Record<string, string | undefined>,
  transport: typeof fetch = fetch,
  capture?: (usage: MeteredUsagePayload) => Promise<void>,
  providerConfigs?: ProviderConfigsMap,
): AsyncGenerator<StreamPart, MeteredUsagePayload, undefined> {
  let rejected = false;
  let rejectedStatus: number | undefined;
  let rawUsage: Record<string, unknown> | undefined;
  let capturedUsage: MeteredUsagePayload | undefined;
  let sdkUsage: TokenUsage | undefined;

  const hasTools = Boolean(request.tools && Object.keys(request.tools).length);

  const kit = buildKit(aiModel, keys, transport, {
    operation: "text.stream",
    hasImages: request.hasImages,
    hasTools,
    hasStructuredOutput: false,
    providerConfigs,
    onProviderId: request.onProviderId,
    onRejected: (status) => {
      rejected = true;
      rejectedStatus = status;
    },
    onUsageSnapshot: (raw) => {
      rawUsage = raw;
    },
    onRawUsage: async (raw) => {
      rawUsage = raw;
      capturedUsage = providerUsage(aiModel.provider, raw);
      if (capture) await capture(capturedUsage);
    },
  });

  const signal = withTimeout(request.abortSignal, STREAM_TIMEOUT_MS);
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
      abortSignal: signal,
    })) {
      if (part.type === "usage") {
        sdkUsage = part.usage;
      }
      if (part.type === "error") {
        if (rejected) throw new ProviderRejected(part.message, rejectedStatus);
        throw new Error(part.message);
      }
      yield part;
    }
    signal.throwIfAborted();
  } catch (error) {
    if (rejected && !(error instanceof ProviderRejected)) {
      throw new ProviderRejected("Provider rejected request", rejectedStatus);
    }
    if (!capturedUsage && capture) {
      let partialUsage: MeteredUsagePayload | undefined;
      try {
        if (rawUsage) partialUsage = providerUsage(aiModel.provider, rawUsage);
      } catch {
        // Some providers send incomplete counters before their final usage.
      }
      if (
        !partialUsage &&
        sdkUsage &&
        (sdkUsage.inputTokens > 0 || sdkUsage.outputTokens > 0) &&
        getAiProviderCostMode(aiModel.provider) !== "provider_cost"
      ) {
        partialUsage = tokenUsageToMetered(aiModel.provider, sdkUsage);
      }
      if (partialUsage) await capture({ ...partialUsage, status: "partial" });
    }
    throw error;
  }

  let usage = capturedUsage;
  if (!usage && rawUsage) {
    usage = providerUsage(aiModel.provider, rawUsage);
    if (capture) await capture(usage);
  }
  if (
    !usage &&
    sdkUsage &&
    getAiProviderCostMode(aiModel.provider) !== "provider_cost"
  ) {
    usage = tokenUsageToMetered(aiModel.provider, sdkUsage);
    if (capture) await capture(usage);
  }
  if (!usage) throw new Error("MISSING_PROVIDER_USAGE");
  return usage;
}
