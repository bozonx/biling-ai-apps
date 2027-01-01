import { BadRequestException } from "@nestjs/common";
import {
  jsonSchema,
  tool,
  type ModelMessage,
  type ToolChoice,
  type ToolSet,
} from "ai";
import type { ProviderOptions } from "@bozonx/ai-kit";
import { z } from "zod";

const contentPartSchema = z.union([
  z.object({ type: z.literal("text"), text: z.string() }).passthrough(),
  z
    .object({
      type: z.literal("image_url"),
      image_url: z.union([
        z.string(),
        z.object({ url: z.string(), detail: z.string().optional() }),
      ]),
    })
    .passthrough(),
  z.object({ type: z.string() }).passthrough(),
]);

const toolCallSchema = z
  .object({
    id: z.string().min(1),
    type: z.literal("function").optional(),
    function: z.object({
      name: z.string().min(1),
      arguments: z.string(),
    }),
  })
  .passthrough();

const messageSchema = z
  .object({
    role: z.enum(["system", "developer", "user", "assistant", "tool"]),
    content: z
      .union([z.string(), z.array(contentPartSchema), z.null()])
      .optional(),
    tool_calls: z.array(toolCallSchema).optional(),
    tool_call_id: z.string().optional(),
    name: z.string().optional(),
  })
  .passthrough();

const toolDefSchema = z
  .object({
    type: z.literal("function"),
    function: z
      .object({
        name: z.string().min(1),
        description: z.string().optional(),
        parameters: z.record(z.string(), z.unknown()).optional(),
        strict: z.boolean().optional(),
      })
      .passthrough(),
  })
  .passthrough();

const toolChoiceSchema = z.union([
  z.enum(["auto", "none", "required"]),
  z.object({
    type: z.literal("function"),
    function: z.object({ name: z.string().min(1) }),
  }),
]);

const responseFormatSchema = z.union([
  z.object({ type: z.literal("text") }),
  z.object({ type: z.literal("json_object") }),
  z.object({
    type: z.literal("json_schema"),
    json_schema: z
      .object({
        name: z.string().optional(),
        description: z.string().optional(),
        schema: z.record(z.string(), z.unknown()).optional(),
        strict: z.boolean().optional(),
      })
      .passthrough(),
  }),
]);

export const openAiChatRequestSchema = z
  .object({
    model: z.string().min(1).max(200),
    messages: z.array(messageSchema).min(1).max(200),
    temperature: z.number().min(0).max(2).optional(),
    max_tokens: z.number().int().min(1).max(65536).optional(),
    max_completion_tokens: z.number().int().min(1).max(65536).optional(),
    stream: z.boolean().optional(),
    stream_options: z
      .object({ include_usage: z.boolean().optional() })
      .passthrough()
      .optional(),
    tools: z.array(toolDefSchema).optional(),
    tool_choice: toolChoiceSchema.optional(),
    response_format: responseFormatSchema.optional(),
    thinking: z.record(z.string(), z.unknown()).optional(),
    reasoning_effort: z.string().optional(),
  })
  .passthrough();

export type OpenAiChatRequest = z.infer<typeof openAiChatRequestSchema>;

function safeJsonParse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function contentToText(
  content: z.infer<typeof messageSchema>["content"],
): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (part.type === "text" && "text" in part ? part.text : ""))
    .join("");
}

function isPrivateHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    lower === "localhost" ||
    lower.endsWith(".local") ||
    lower.endsWith(".internal")
  ) {
    return true;
  }
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(lower);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      return true;
    }
  }
  if (
    lower === "::1" ||
    lower === "::" ||
    lower.startsWith("fc") ||
    lower.startsWith("fd") ||
    lower.startsWith("fe80:") ||
    lower.startsWith("::ffff:")
  ) {
    return true;
  }
  return false;
}

function parseImagePart(url: string) {
  const dataMatch = /^data:([^;]+);base64,(.+)$/s.exec(url);
  if (dataMatch) {
    return {
      type: "image" as const,
      image: Buffer.from(dataMatch[2]!, "base64"),
      mediaType: dataMatch[1]!,
    };
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new BadRequestException({ code: "INVALID_IMAGE_URL" });
  }
  if (parsed.protocol !== "https:" || isPrivateHostname(parsed.hostname)) {
    throw new BadRequestException({ code: "INVALID_IMAGE_URL" });
  }
  return {
    type: "image" as const,
    image: parsed,
  };
}

export function toModelMessages(
  openAiMessages: OpenAiChatRequest["messages"],
): {
  system?: string;
  messages: ModelMessage[];
  hasImages: boolean;
} {
  const systemParts: string[] = [];
  const messages: ModelMessage[] = [];
  const toolNames = new Map<string, string>();
  let hasImages = false;

  for (const msg of openAiMessages) {
    if (msg.role === "system" || msg.role === "developer") {
      const text = contentToText(msg.content);
      if (text) systemParts.push(text);
      continue;
    }

    if (msg.role === "user") {
      if (typeof msg.content === "string" || !Array.isArray(msg.content)) {
        messages.push({ role: "user", content: msg.content ?? "" });
        continue;
      }
      const parts: Array<
        | { type: "text"; text: string }
        | { type: "image"; image: Buffer | URL; mediaType?: string }
      > = [];
      for (const part of msg.content) {
        if (part.type === "text" && "text" in part) {
          parts.push({ type: "text", text: String(part.text) });
        } else if (part.type === "image_url" && "image_url" in part) {
          const rawImage = part.image_url;
          const url =
            typeof rawImage === "string"
              ? rawImage
              : rawImage &&
                  typeof rawImage === "object" &&
                  "url" in rawImage &&
                  typeof rawImage.url === "string"
                ? rawImage.url
                : undefined;
          if (url) {
            hasImages = true;
            parts.push(parseImagePart(url));
          }
        }
      }
      messages.push({
        role: "user",
        content: parts.length ? parts : "",
      });
      continue;
    }

    if (msg.role === "assistant") {
      const text = contentToText(msg.content);
      if (msg.tool_calls && msg.tool_calls.length > 0) {
        const parts: Array<
          | { type: "text"; text: string }
          | {
              type: "tool-call";
              toolCallId: string;
              toolName: string;
              input: unknown;
            }
        > = [];
        if (text) parts.push({ type: "text", text });
        for (const tc of msg.tool_calls) {
          toolNames.set(tc.id, tc.function.name);
          parts.push({
            type: "tool-call",
            toolCallId: tc.id,
            toolName: tc.function.name,
            input: safeJsonParse(tc.function.arguments),
          });
        }
        messages.push({ role: "assistant", content: parts });
      } else {
        messages.push({ role: "assistant", content: text });
      }
      continue;
    }

    if (msg.role === "tool") {
      const toolCallId = msg.tool_call_id ?? "unknown";
      const toolName = msg.name ?? toolNames.get(toolCallId) ?? "tool";
      const rawText = contentToText(msg.content);
      messages.push({
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId,
            toolName,
            output: { type: "text", value: rawText },
          },
        ],
      });
    }
  }

  return {
    ...(systemParts.length ? { system: systemParts.join("\n\n") } : {}),
    messages,
    hasImages,
  };
}

export function toAiTools(
  openAiTools: OpenAiChatRequest["tools"],
): ToolSet | undefined {
  if (!openAiTools || openAiTools.length === 0) return undefined;
  const tools: ToolSet = {};
  for (const item of openAiTools) {
    tools[item.function.name] = tool({
      ...(item.function.description
        ? { description: item.function.description }
        : {}),
      inputSchema: jsonSchema(
        (item.function.parameters ?? {
          type: "object",
          properties: {},
        }) as Parameters<typeof jsonSchema>[0],
      ),
    });
  }
  return tools;
}

export function toAiToolChoice(
  choice: OpenAiChatRequest["tool_choice"],
): ToolChoice<ToolSet> | undefined {
  if (!choice) return undefined;
  if (typeof choice === "string") return choice;
  return { type: "tool", toolName: choice.function.name };
}

const providerOptions: Partial<
  Record<string, (request: OpenAiChatRequest) => ProviderOptions | undefined>
> = {
  deepseek: ({ thinking }) =>
    thinking
      ? { deepseek: { thinking: thinking as Record<string, string> } }
      : undefined,
  openai: ({ reasoning_effort }) =>
    reasoning_effort
      ? { openai: { reasoningEffort: reasoning_effort } }
      : undefined,
  openrouter: ({ reasoning_effort }) =>
    reasoning_effort
      ? { openrouter: { reasoning: { effort: reasoning_effort } } }
      : undefined,
};

export function toProviderOptions(
  provider: string,
  request: OpenAiChatRequest,
): ProviderOptions | undefined {
  return Object.hasOwn(providerOptions, provider)
    ? providerOptions[provider]?.(request)
    : undefined;
}

export function estimateOpenAiInputTokens(request: OpenAiChatRequest): number {
  let tokens = 0;
  for (const msg of request.messages) {
    tokens += 12;
    if (typeof msg.content === "string") {
      tokens += Math.ceil(Buffer.byteLength(msg.content) / 3);
    } else if (Array.isArray(msg.content)) {
      for (const part of msg.content) {
        if (part.type === "text" && "text" in part) {
          tokens += Math.ceil(Buffer.byteLength(String(part.text)) / 3);
        } else if (part.type === "image_url") {
          // Conservative reserve estimate for an image
          tokens += 1024;
        }
      }
    }
    if (msg.tool_calls) {
      tokens += Math.ceil(
        Buffer.byteLength(JSON.stringify(msg.tool_calls)) / 3,
      );
    }
  }
  if (request.tools) {
    tokens += Math.ceil(Buffer.byteLength(JSON.stringify(request.tools)) / 3);
  }
  return Math.max(1, tokens);
}

export function mapFinishReason(
  reason: string,
): "stop" | "length" | "tool_calls" | "content_filter" {
  switch (reason) {
    case "length":
      return "length";
    case "tool-calls":
    case "tool_calls":
      return "tool_calls";
    case "content-filter":
    case "content_filter":
      return "content_filter";
    default:
      return "stop";
  }
}

export function formatOpenAiUsage(meters: Record<string, string>) {
  const input =
    Number(meters.input_tokens ?? 0) +
    Number(meters.cached_input_tokens ?? 0) +
    Number(meters.cache_write_tokens ?? 0) +
    Number(meters.audio_input_tokens ?? 0);
  const reasoning = Number(meters.reasoning_tokens ?? 0);
  const output =
    Number(meters.output_tokens ?? 0) +
    Number(meters.audio_output_tokens ?? 0) +
    reasoning;
  return {
    prompt_tokens: input,
    completion_tokens: output,
    total_tokens: input + output,
    ...(reasoning
      ? { completion_tokens_details: { reasoning_tokens: reasoning } }
      : {}),
    ...(meters.cached_input_tokens
      ? {
          prompt_tokens_details: {
            cached_tokens: Number(meters.cached_input_tokens),
          },
        }
      : {}),
  };
}

export function formatSseChunk(data: unknown): string {
  return `data: ${JSON.stringify(data)}\n\n`;
}
