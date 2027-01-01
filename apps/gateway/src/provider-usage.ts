import type { TokenUsage } from "@bozonx/ai-kit";
import { getAiProviderCostMode, getAiProviderSpec } from "@billing/contracts";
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

export function providerUsage(
  provider: string,
  raw: Record<string, unknown>,
): MeteredUsagePayload {
  const count = (value: unknown) => {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
      throw new Error("INVALID_PROVIDER_USAGE");
    return BigInt(value);
  };
  const meters: Record<string, string> = {};
  const usageFormat = getAiProviderSpec(provider)?.tokenUsage;
  if (usageFormat === "google") {
    const cached = count(raw.cachedContentTokenCount ?? 0);
    meters.input_tokens = (count(raw.promptTokenCount) - cached).toString();
    meters.output_tokens = (
      count(raw.candidatesTokenCount ?? 0) + count(raw.thoughtsTokenCount ?? 0)
    ).toString();
    if (cached) meters.cached_input_tokens = cached.toString();
  } else if (usageFormat === "anthropic") {
    meters.input_tokens = count(raw.input_tokens).toString();
    meters.output_tokens = count(raw.output_tokens).toString();
    if (raw.cache_read_input_tokens)
      meters.cached_input_tokens = count(
        raw.cache_read_input_tokens,
      ).toString();
    if (raw.cache_creation_input_tokens)
      meters.cache_write_tokens = count(
        raw.cache_creation_input_tokens,
      ).toString();
  } else {
    const details = (raw.prompt_tokens_details ?? raw.input_tokens_details) as
      { cached_tokens?: number } | undefined;
    const cached = count(
      details?.cached_tokens ?? raw.prompt_cache_hit_tokens ?? 0,
    );
    meters.input_tokens = (
      count(raw.prompt_tokens ?? raw.input_tokens) - cached
    ).toString();
    meters.output_tokens = count(
      raw.completion_tokens ?? raw.output_tokens,
    ).toString();
    if (cached) meters.cached_input_tokens = cached.toString();
  }
  if (Object.values(meters).some((v) => BigInt(v) < 0n))
    throw new Error("INVALID_PROVIDER_USAGE");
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
  const cached = Math.max(0, usage.cachedInputTokens);
  const input = Math.max(0, usage.inputTokens - cached);
  const reasoning =
    getAiProviderSpec(provider)?.tokenUsage === "google"
      ? Math.max(0, usage.reasoningTokens ?? 0)
      : 0;
  const output = Math.max(0, usage.outputTokens + reasoning);
  const meters: Record<string, string> = {
    input_tokens: String(input),
    output_tokens: String(output),
  };
  if (cached > 0) meters.cached_input_tokens = String(cached);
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
        const found = extractRawUsageFromChunk(parsed);
        if (found) merged = mergeRawUsage(merged, found);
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
    const found = extractRawUsageFromChunk(body);
    if (found) await onRawUsage(found);
  } catch {
    // Non-JSON response body
  }
  return response;
}
