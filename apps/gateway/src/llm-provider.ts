import { createOpenAI } from "@ai-sdk/openai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import {
  getAiProviderSpec,
  type ProviderCredentialConfig,
} from "@billing/contracts";
import type { ProviderFactory } from "@bozonx/ai-kit";

type UsageFormat = "openai" | "google" | "anthropic";
type Protocol =
  | "openai"
  | "openai_chat"
  | "openai_chat_override"
  | "openrouter"
  | "anthropic"
  | "google";

const LLM_PROVIDERS = new Map<
  string,
  { protocol: Protocol; usage: UsageFormat }
>([
  ["openai", { protocol: "openai", usage: "openai" }],
  ["anthropic", { protocol: "anthropic", usage: "anthropic" }],
  ["google", { protocol: "google", usage: "google" }],
  ["openrouter", { protocol: "openrouter", usage: "openai" }],
  ["deepseek", { protocol: "openai_chat_override", usage: "openai" }],
  ["groq", { protocol: "openai_chat", usage: "openai" }],
]);

export function tokenUsageFormat(provider: string): UsageFormat {
  return LLM_PROVIDERS.get(provider)?.usage ?? "openai";
}

export function createProviderFactory(
  provider: string,
  config?: ProviderCredentialConfig | null,
): ProviderFactory | undefined {
  const adapter = LLM_PROVIDERS.get(provider);
  if (!adapter) return undefined;
  const baseURL = config?.baseUrl;
  const organization = config?.organizationId;
  switch (adapter.protocol) {
    case "openai":
      if (!baseURL && !organization) return undefined;
      return ({ apiKey, modelId, fetch }) => {
        const client = createOpenAI({ apiKey, baseURL, organization, fetch });
        return baseURL ? client.chat(modelId) : client(modelId);
      };
    case "openai_chat":
    case "openai_chat_override":
      if (adapter.protocol === "openai_chat_override" && !baseURL)
        return undefined;
      return ({ apiKey, modelId, fetch }) =>
        createOpenAI({
          apiKey,
          baseURL: baseURL ?? getAiProviderSpec(provider)?.baseUrl,
          organization:
            adapter.protocol === "openai_chat" ? organization : undefined,
          fetch,
        }).chat(modelId);
    case "openrouter":
      return ({ apiKey, modelId, fetch }) =>
        createOpenRouter({
          apiKey,
          compatibility: "strict",
          baseURL,
          fetch,
        }).chat(modelId, { usage: { include: true } });
    case "anthropic":
      return baseURL
        ? ({ apiKey, modelId, fetch }) =>
            createAnthropic({ apiKey, baseURL, fetch })(modelId)
        : undefined;
    case "google":
      return baseURL
        ? ({ apiKey, modelId, fetch }) =>
            createGoogleGenerativeAI({ apiKey, baseURL, fetch })(modelId)
        : undefined;
  }
}
