import { tokenUsageFormat } from "./llm-provider.js";
import type { TokenUsage } from "@bozonx/ai-kit";
import { getAiProviderCostMode } from "@billing/contracts";
import type { Delivery } from "./outbox.js";

export type MeteredUsagePayload = NonNullable<
  Extract<Delivery, { action: "commit" | "release" }>["usage"]
>;

export function usdToNanos(value: number): string {
  if (!Number.isFinite(value) || value < 0)
    throw new Error("INVALID_PROVIDER_COST");
  const match = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(String(value))!;
  const digits = BigInt(match[1]! + (match[2] ?? ""));
  const shift = 9 + Number(match[3] ?? 0) - (match[2]?.length ?? 0);
  const divisor = shift < 0 ? 10n ** BigInt(-shift) : 1n;
  const nanos =
    shift >= 0
      ? digits * 10n ** BigInt(shift)
      : (digits + divisor - 1n) / divisor;
  if (nanos > 9223372036854775807n) throw new Error("INVALID_PROVIDER_COST");
  return nanos.toString();
}

function count(value: unknown): bigint {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw new Error("INVALID_PROVIDER_USAGE");
  return BigInt(value);
}

function tokenMeters(
  input: bigint,
  output: bigint,
  cached: bigint,
  reasoning: bigint,
  cacheWrite = 0n,
) {
  if (input < 0n || output < 0n) throw new Error("INVALID_PROVIDER_USAGE");
  return {
    input_tokens: String(input),
    output_tokens: String(output),
    ...(cached ? { cached_input_tokens: String(cached) } : {}),
    ...(reasoning ? { reasoning_tokens: String(reasoning) } : {}),
    ...(cacheWrite ? { cache_write_tokens: String(cacheWrite) } : {}),
  };
}

const tokenNormalizers = {
  google(raw: Record<string, unknown>) {
    const cached = count(raw.cachedContentTokenCount ?? 0);
    return tokenMeters(
      count(raw.promptTokenCount) +
        count(raw.toolUsePromptTokenCount ?? 0) -
        cached,
      count(raw.candidatesTokenCount ?? 0),
      cached,
      count(raw.thoughtsTokenCount ?? 0),
    );
  },
  anthropic(raw: Record<string, unknown>) {
    const details = raw.output_tokens_details as
      { thinking_tokens?: number } | undefined;
    const reasoning = count(details?.thinking_tokens ?? 0);
    return tokenMeters(
      count(raw.input_tokens),
      count(raw.output_tokens) - reasoning,
      count(raw.cache_read_input_tokens ?? 0),
      reasoning,
      count(raw.cache_creation_input_tokens ?? 0),
    );
  },
  openai(raw: Record<string, unknown>) {
    const inputDetails = (raw.prompt_tokens_details ??
      raw.input_tokens_details) as { cached_tokens?: number } | undefined;
    const outputDetails = (raw.completion_tokens_details ??
      raw.output_tokens_details) as { reasoning_tokens?: number } | undefined;
    const cached = count(
      inputDetails?.cached_tokens ?? raw.prompt_cache_hit_tokens ?? 0,
    );
    const reasoning = count(outputDetails?.reasoning_tokens ?? 0);
    return tokenMeters(
      count(raw.prompt_tokens ?? raw.input_tokens) - cached,
      count(raw.completion_tokens ?? raw.output_tokens) - reasoning,
      cached,
      reasoning,
    );
  },
};

export function providerUsage(
  provider: string,
  raw: Record<string, unknown>,
): MeteredUsagePayload {
  const meters = tokenNormalizers[tokenUsageFormat(provider)](raw);
  const usage: MeteredUsagePayload = { meters, rawUsage: raw };
  if (getAiProviderCostMode(provider) === "provider_cost") {
    const cost = raw.cost;
    if (typeof cost !== "number" || !Number.isFinite(cost) || cost < 0)
      throw new Error("MISSING_PROVIDER_COST");
    usage.providerCostNanos = usdToNanos(cost);
  }
  return usage;
}

export function tokenUsageToMetered(
  provider: string,
  usage: TokenUsage,
): MeteredUsagePayload {
  if (getAiProviderCostMode(provider) === "provider_cost")
    throw new Error("MISSING_PROVIDER_COST");
  const cached = count(usage.cachedInputTokens);
  const reasoning = count(usage.reasoningTokens ?? 0);
  const meters = tokenMeters(
    count(usage.inputTokens) - cached,
    count(usage.outputTokens) - reasoning,
    cached,
    reasoning,
  );
  return {
    meters,
    rawUsage: {
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cachedInputTokens: usage.cachedInputTokens,
      reasoningTokens: usage.reasoningTokens,
    },
  };
}

export function extractRawUsageFromChunk(
  payload: unknown,
): Record<string, unknown> | undefined {
  if (!payload || typeof payload !== "object") return undefined;
  const record = payload as Record<string, unknown>;
  const direct = record.usage ?? record.usageMetadata;
  if (direct && typeof direct === "object")
    return direct as Record<string, unknown>;
  const message = record.message;
  if (message && typeof message === "object") {
    const nested = (message as Record<string, unknown>).usage;
    if (nested && typeof nested === "object")
      return nested as Record<string, unknown>;
  }
  return undefined;
}

export function mergeRawUsage(
  current: Record<string, unknown> | undefined,
  next: Record<string, unknown>,
): Record<string, unknown> {
  return current ? { ...current, ...next } : { ...next };
}

export async function inspectProviderResponse(
  response: Response,
  onRawUsage: (raw: Record<string, unknown>) => Promise<void> | void,
  onUsageSnapshot?: (raw: Record<string, unknown>) => void,
  onProviderId?: (id: string) => void,
): Promise<Response> {
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("text/event-stream") && response.body) {
    const decoder = new TextDecoder();
    let buffer = "";
    let merged: Record<string, unknown> | undefined;
    const parseLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) return;
      const data = trimmed.slice(5).trim();
      if (!data || data === "[DONE]") return;
      try {
        const parsed: unknown = JSON.parse(data);
        if (
          parsed &&
          typeof parsed === "object" &&
          "id" in parsed &&
          typeof parsed.id === "string"
        )
          onProviderId?.(parsed.id);
        const found = extractRawUsageFromChunk(parsed);
        if (found) {
          merged = mergeRawUsage(merged, found);
          onUsageSnapshot?.(merged);
        }
      } catch {
        // Ignore non-JSON SSE lines
      }
    };
    const stream = response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          controller.enqueue(chunk);
          buffer += decoder.decode(chunk, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          for (const line of lines) parseLine(line);
        },
        async flush() {
          buffer += decoder.decode();
          if (buffer) parseLine(buffer);
          if (merged) await onRawUsage(merged);
        },
      }),
    );
    return new Response(stream, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  }
  const cloned = response.clone();
  try {
    const body = (await cloned.json()) as unknown;
    if (
      body &&
      typeof body === "object" &&
      "id" in body &&
      typeof body.id === "string"
    )
      onProviderId?.(body.id);
    const found = extractRawUsageFromChunk(body);
    if (found) await onRawUsage(found);
  } catch {
    // Non-JSON response body
  }
  return response;
}
