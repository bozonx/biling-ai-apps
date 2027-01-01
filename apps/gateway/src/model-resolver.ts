import {
  BadRequestException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { z } from "zod";
import {
  isGatewayModelExecutable,
  configuredWebOperations,
  supportsAiOperation,
  type AiOperation,
  type AiModelKind,
  type GatewayCatalog,
} from "@billing/contracts";
import type { GatewayAuthContext } from "./auth.js";

export function listCatalogModels(
  catalog: GatewayCatalog,
  keys: Record<string, string | undefined>,
  kindFilter: AiModelKind | "all" = "llm",
) {
  const created = Math.floor(Date.now() / 1000);
  return {
    object: "list" as const,
    data: catalog.models
      .filter(
        (model) =>
          model.hasActivePrice &&
          isGatewayModelExecutable(model) &&
          (kindFilter === "all" || model.kind === kindFilter),
      )
      .map((model) => ({
        id:
          model.variant === "standard"
            ? `${model.provider}/${model.model}`
            : `${model.provider}/${model.model}:${model.variant}`,
        object: "model" as const,
        created,
        owned_by: model.provider,
        kind: model.kind,
        variant: model.variant,
        status: model.status,
        billing_model_id: model.id,
        configured: Boolean(keys[model.provider]),
        display_name: model.displayName ?? null,
        context_window_tokens: model.contextWindowTokens ?? null,
        max_output_tokens: model.maxOutputTokens ?? null,
        capabilities: {
          ...model.capabilities,
          images: model.canUseImages,
          audio: model.canUseAudio,
          video: model.canUseVideo,
          pdf: model.canUsePdf,
          tools: model.canUseTools,
          reasoning: model.supportsReasoning || model.variant === "reasoning",
          structured_output: model.supportsStructuredOutput,
          web_search: model.supportsWebSearch,
          diarization: model.supportsDiarization,
        },
      })),
  };
}

export function resolveAccountId(
  cfg: {
    NODE_ENV: string;
    DEV_ACCOUNT_ENABLED?: boolean;
    DEV_ACCOUNT_ID?: string;
  },
  authContext: GatewayAuthContext,
  headerAccountId?: string,
): string {
  // In User JWT, PAT, and WS-ticket modes the account is strictly bound to
  // the verified credential; client-supplied x-billing-account-id is ignored.
  if (authContext.accountId) {
    return authContext.accountId;
  }
  if (headerAccountId) {
    const parsed = z.uuid().safeParse(headerAccountId);
    if (!parsed.success)
      throw new BadRequestException({ code: "INVALID_ACCOUNT_ID" });
    return parsed.data;
  }
  if (
    cfg.NODE_ENV !== "production" &&
    cfg.DEV_ACCOUNT_ENABLED &&
    cfg.DEV_ACCOUNT_ID
  ) {
    const parsed = z.uuid().safeParse(cfg.DEV_ACCOUNT_ID);
    if (!parsed.success)
      throw new ServiceUnavailableException({
        code: "INVALID_DEV_ACCOUNT_ID",
      });
    return parsed.data;
  }
  throw new BadRequestException({ code: "ACCOUNT_REQUIRED" });
}

type CatalogModel = GatewayCatalog["models"][number];

export function resolveTarget(
  catalog: GatewayCatalog,
  accountId: string,
  options: {
    kind: AiModelKind;
    operation?: AiOperation;
    fallbackKind?: AiModelKind;
    provider?: string;
    requestedModel?: string;
    headerFeatureId?: string;
    preferredFeatureKeys: readonly string[];
    defaultFeatureKeys?: readonly string[];
    eligible?: (model: CatalogModel) => boolean;
    preferredModel?: (model: CatalogModel) => boolean;
  },
) {
  const { kind, fallbackKind, provider, requestedModel, headerFeatureId } =
    options;
  const eligible = catalog.models.filter(
    (model) =>
      model.hasActivePrice &&
      model.status !== "disabled" &&
      isGatewayModelExecutable(model) &&
      (!provider || model.provider === provider) &&
      (options.operation
        ? supportsAiOperation(model, options.operation) ||
          model.kind === fallbackKind
        : model.kind === kind || model.kind === fallbackKind) &&
      (options.eligible?.(model) ?? true),
  );
  const primary = eligible.filter((model) => model.kind === kind);
  const featureDefault = findFeature(
    catalog,
    options.defaultFeatureKeys ?? options.preferredFeatureKeys,
  )?.defaultModelId;
  const model = requestedModel
    ? (matchModel(primary, requestedModel, Boolean(provider)) ??
      matchModel(
        eligible.filter((model) => model.kind === fallbackKind),
        requestedModel,
        Boolean(provider),
      ))
    : (eligible.find((entry) => entry.id === featureDefault) ??
      (options.preferredModel
        ? primary.find(options.preferredModel)
        : undefined) ??
      primary[0]);

  if (!model) throw new BadRequestException({ code: "MODEL_NOT_FOUND" });
  if (headerFeatureId) {
    const parsed = z.uuid().safeParse(headerFeatureId);
    if (!parsed.success)
      throw new BadRequestException({ code: "INVALID_FEATURE_ID" });
    return { accountId, featureId: parsed.data, modelId: model.id, model };
  }
  const feature =
    findFeature(catalog, options.preferredFeatureKeys) ??
    catalog.features.find((entry) => entry.defaultModelId === model.id) ??
    (catalog.features.length === 1 ? catalog.features[0] : undefined);
  if (!feature)
    throw new ServiceUnavailableException({ code: "FEATURE_NOT_CONFIGURED" });
  return { accountId, featureId: feature.id, modelId: model.id, model };
}

function findFeature(catalog: GatewayCatalog, keys: readonly string[]) {
  return keys
    .map((key) => catalog.features.find((feature) => feature.key === key))
    .find(Boolean);
}

function matchModel(
  models: CatalogModel[],
  requested: string,
  providerScoped: boolean,
) {
  const qualified = (model: CatalogModel) => `${model.provider}/${model.model}`;
  const exact =
    models.find((model) => model.id === requested) ??
    models.find(
      (model) => `${qualified(model)}:${model.variant}` === requested,
    ) ??
    models.find(
      (model) => qualified(model) === requested && model.variant === "standard",
    );
  if (exact) return exact;
  const groups = [
    models.filter((model) => qualified(model) === requested),
    models.filter(
      (model) => model.model === requested && model.variant === "standard",
    ),
    models.filter((model) => model.model === requested),
  ];
  return groups.find(
    (group) => group.length === 1 || (providerScoped && group.length > 0),
  )?.[0];
}

export function resolveSttTarget(
  catalog: GatewayCatalog,
  accountId: string,
  provider: string,
  requestedModel: string | undefined,
  headerFeatureId?: string,
  options?: {
    allowLlmFallback?: boolean;
    preferredFeatureKey?: "stt.live" | "stt.transcribe";
  },
) {
  const preferred = options?.preferredFeatureKey ?? "stt.live";
  return resolveTarget(catalog, accountId, {
    kind: "stt",
    fallbackKind: options?.allowLlmFallback ? "llm" : undefined,
    provider,
    eligible: (model) =>
      model.kind === "llm"
        ? Boolean(options?.allowLlmFallback && preferred === "stt.live")
        : supportsAiOperation(
            model,
            preferred === "stt.live" ? "speech.realtime" : "speech.transcribe",
          ),
    requestedModel: requestedModel?.trim().replace(/^models\//, ""),
    headerFeatureId,
    preferredFeatureKeys: [
      preferred,
      preferred === "stt.live" ? "stt.transcribe" : "stt.live",
    ],
    defaultFeatureKeys: ["stt.live", "stt.transcribe"],
  });
}

export function resolveChatTarget(
  catalog: GatewayCatalog,
  accountId: string,
  requestedModel: string,
  headerFeatureId?: string,
  operation: "text.generate" | "text.stream" = "text.generate",
) {
  if (!requestedModel)
    throw new BadRequestException({ code: "MODEL_NOT_FOUND" });
  return resolveTarget(catalog, accountId, {
    kind: "llm",
    operation,
    requestedModel,
    headerFeatureId,
    preferredFeatureKeys: ["llm.chat", "llm.generate"],
  });
}

export function resolveMtTarget(
  catalog: GatewayCatalog,
  accountId: string,
  requestedModel: string,
  headerFeatureId?: string,
) {
  if (!requestedModel.trim())
    throw new BadRequestException({ code: "MODEL_NOT_FOUND" });
  return resolveTarget(catalog, accountId, {
    kind: "mt",
    operation: "text.translate",
    requestedModel: requestedModel.trim(),
    headerFeatureId,
    preferredFeatureKeys: ["mt.translate"],
  });
}

export function resolveWebTarget(
  catalog: GatewayCatalog,
  accountId: string,
  operation: "search" | "fetch",
  requestedModel?: string,
  headerFeatureId?: string,
) {
  const preferred = operation === "search" ? "web.search" : "web.fetch";
  return resolveTarget(catalog, accountId, {
    kind: "search",
    operation: operation === "search" ? "web.search" : "web.fetch",
    requestedModel: requestedModel?.trim(),
    headerFeatureId,
    preferredFeatureKeys: [
      preferred,
      operation === "search" ? "web.fetch" : "web.search",
    ],
    defaultFeatureKeys: [preferred],
    preferredModel: (model) =>
      configuredWebOperations(model.capabilities)?.includes(operation) ?? false,
    eligible: (model) =>
      configuredWebOperations(model.capabilities)?.includes(operation) ?? true,
  });
}
