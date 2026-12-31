import {
  BadRequestException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { z } from "zod";
import {
  isGatewayModelExecutable,
  type GatewayCatalog,
} from "@billing/contracts";
import type { GatewayAuthContext } from "./auth.js";

export function listCatalogModels(
  catalog: GatewayCatalog,
  keys: Record<string, string | undefined>,
  kindFilter: "llm" | "stt" | "mt" | "search" | "all" = "llm",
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
  const normalizedRequested = requestedModel?.trim().replace(/^models\//, "");

  const eligible = catalog.models.filter(
    (m) =>
      m.hasActivePrice &&
      isGatewayModelExecutable(m) &&
      m.provider === provider &&
      (m.kind === "stt" || (options?.allowLlmFallback && m.kind === "llm")),
  );

  const pickByKind = (kind: "stt" | "llm") => {
    const pool = eligible.filter((m) => m.kind === kind);
    if (!normalizedRequested) return undefined;
    return (
      pool.find((m) => m.id === normalizedRequested) ??
      pool.find(
        (m) => `${m.provider}/${m.model}:${m.variant}` === normalizedRequested,
      ) ??
      pool.find(
        (m) =>
          `${m.provider}/${m.model}` === normalizedRequested &&
          m.variant === "standard",
      ) ??
      pool.find(
        (m) => m.model === normalizedRequested && m.variant === "standard",
      ) ??
      pool.find((m) => m.model === normalizedRequested)
    );
  };

  const model =
    pickByKind("stt") ??
    (options?.allowLlmFallback ? pickByKind("llm") : undefined) ??
    (!normalizedRequested
      ? (() => {
          const sttFeature =
            catalog.features.find((f) => f.key === "stt.live") ??
            catalog.features.find((f) => f.key === "stt.transcribe");
          if (sttFeature?.defaultModelId) {
            const def = eligible.find(
              (m) => m.id === sttFeature.defaultModelId,
            );
            if (def) return def;
          }
          return eligible.find((m) => m.kind === "stt");
        })()
      : undefined);

  if (!model) throw new BadRequestException({ code: "MODEL_NOT_FOUND" });

  let featureId: string | undefined;
  if (headerFeatureId) {
    const parsed = z.uuid().safeParse(headerFeatureId);
    if (!parsed.success)
      throw new BadRequestException({ code: "INVALID_FEATURE_ID" });
    featureId = parsed.data;
  } else {
    const preferredKey = options?.preferredFeatureKey ?? "stt.live";
    const fallbackKey =
      preferredKey === "stt.live" ? "stt.transcribe" : "stt.live";
    const feature =
      catalog.features.find((f) => f.key === preferredKey) ??
      catalog.features.find((f) => f.key === fallbackKey) ??
      catalog.features.find((f) => f.defaultModelId === model.id) ??
      (catalog.features.length === 1 ? catalog.features[0] : undefined);
    if (!feature)
      throw new ServiceUnavailableException({
        code: "FEATURE_NOT_CONFIGURED",
      });
    featureId = feature.id;
  }

  return { accountId, featureId, modelId: model.id, model };
}

export function resolveChatTarget(
  catalog: GatewayCatalog,
  accountId: string,
  requestedModel: string,
  headerFeatureId?: string,
) {
  const llmModels = catalog.models.filter(
    (m) => m.hasActivePrice && isGatewayModelExecutable(m),
  );

  const model =
    llmModels.find((m) => m.id === requestedModel) ??
    llmModels.find(
      (m) => `${m.provider}/${m.model}:${m.variant}` === requestedModel,
    ) ??
    llmModels.find(
      (m) =>
        `${m.provider}/${m.model}` === requestedModel &&
        m.variant === "standard",
    ) ??
    (() => {
      const byProviderModel = llmModels.filter(
        (m) => `${m.provider}/${m.model}` === requestedModel,
      );
      if (byProviderModel.length === 1) return byProviderModel[0];
      const byStandardModel = llmModels.filter(
        (m) => m.model === requestedModel && m.variant === "standard",
      );
      if (byStandardModel.length === 1) return byStandardModel[0];
      const byModel = llmModels.filter((m) => m.model === requestedModel);
      return byModel.length === 1 ? byModel[0] : undefined;
    })();
  if (!model) throw new BadRequestException({ code: "MODEL_NOT_FOUND" });

  let featureId: string | undefined;
  if (headerFeatureId) {
    const parsed = z.uuid().safeParse(headerFeatureId);
    if (!parsed.success)
      throw new BadRequestException({ code: "INVALID_FEATURE_ID" });
    featureId = parsed.data;
  } else {
    const feature =
      catalog.features.find((f) => f.key === "llm.chat") ??
      catalog.features.find((f) => f.key === "llm.generate") ??
      catalog.features.find((f) => f.defaultModelId === model.id) ??
      (catalog.features.length === 1 ? catalog.features[0] : undefined);
    if (!feature)
      throw new ServiceUnavailableException({
        code: "FEATURE_NOT_CONFIGURED",
      });
    featureId = feature.id;
  }

  return { accountId, featureId, modelId: model.id, model };
}

export function resolveMtTarget(
  catalog: GatewayCatalog,
  accountId: string,
  requestedModel: string,
  headerFeatureId?: string,
) {
  const normalizedRequested = requestedModel.trim();
  const mtModels = catalog.models.filter(
    (m) => m.hasActivePrice && isGatewayModelExecutable(m) && m.kind === "mt",
  );

  const model =
    mtModels.find((m) => m.id === normalizedRequested) ??
    mtModels.find(
      (m) => `${m.provider}/${m.model}:${m.variant}` === normalizedRequested,
    ) ??
    mtModels.find(
      (m) =>
        `${m.provider}/${m.model}` === normalizedRequested &&
        m.variant === "standard",
    ) ??
    (() => {
      const byProviderModel = mtModels.filter(
        (m) => `${m.provider}/${m.model}` === normalizedRequested,
      );
      if (byProviderModel.length === 1) return byProviderModel[0];
      const byStandardModel = mtModels.filter(
        (m) => m.model === normalizedRequested && m.variant === "standard",
      );
      if (byStandardModel.length === 1) return byStandardModel[0];
      const byModel = mtModels.filter((m) => m.model === normalizedRequested);
      return byModel.length === 1 ? byModel[0] : undefined;
    })();
  if (!model) throw new BadRequestException({ code: "MODEL_NOT_FOUND" });

  let featureId: string | undefined;
  if (headerFeatureId) {
    const parsed = z.uuid().safeParse(headerFeatureId);
    if (!parsed.success)
      throw new BadRequestException({ code: "INVALID_FEATURE_ID" });
    featureId = parsed.data;
  } else {
    const feature =
      catalog.features.find((f) => f.key === "mt.translate") ??
      catalog.features.find((f) => f.defaultModelId === model.id) ??
      (catalog.features.length === 1 ? catalog.features[0] : undefined);
    if (!feature)
      throw new ServiceUnavailableException({
        code: "FEATURE_NOT_CONFIGURED",
      });
    featureId = feature.id;
  }

  return { accountId, featureId, modelId: model.id, model };
}

export function resolveWebTarget(
  catalog: GatewayCatalog,
  accountId: string,
  operation: "search" | "fetch",
  requestedModel?: string,
  headerFeatureId?: string,
) {
  const normalizedRequested = requestedModel?.trim();
  const searchModels = catalog.models.filter(
    (m) =>
      m.hasActivePrice && isGatewayModelExecutable(m) && m.kind === "search",
  );

  const preferredKey = operation === "search" ? "web.search" : "web.fetch";
  const fallbackKey = operation === "search" ? "web.fetch" : "web.search";

  const model = normalizedRequested
    ? (searchModels.find((m) => m.id === normalizedRequested) ??
      searchModels.find(
        (m) => `${m.provider}/${m.model}:${m.variant}` === normalizedRequested,
      ) ??
      searchModels.find(
        (m) =>
          `${m.provider}/${m.model}` === normalizedRequested &&
          m.variant === "standard",
      ) ??
      (() => {
        const byProviderModel = searchModels.filter(
          (m) => `${m.provider}/${m.model}` === normalizedRequested,
        );
        if (byProviderModel.length === 1) return byProviderModel[0];
        const byStandardModel = searchModels.filter(
          (m) => m.model === normalizedRequested && m.variant === "standard",
        );
        if (byStandardModel.length === 1) return byStandardModel[0];
        const byModel = searchModels.filter(
          (m) => m.model === normalizedRequested,
        );
        return byModel.length === 1 ? byModel[0] : undefined;
      })())
    : (() => {
        const preferredFeature = catalog.features.find(
          (f) => f.key === preferredKey,
        );
        if (preferredFeature?.defaultModelId) {
          const def = searchModels.find(
            (m) => m.id === preferredFeature.defaultModelId,
          );
          if (def) return def;
        }
        if (operation === "fetch") {
          return (
            searchModels.find((m) => /reader|extract|fetch/i.test(m.model)) ??
            searchModels[0]
          );
        }
        return (
          searchModels.find((m) => /search/i.test(m.model)) ?? searchModels[0]
        );
      })();

  if (!model) throw new BadRequestException({ code: "MODEL_NOT_FOUND" });

  let featureId: string | undefined;
  if (headerFeatureId) {
    const parsed = z.uuid().safeParse(headerFeatureId);
    if (!parsed.success)
      throw new BadRequestException({ code: "INVALID_FEATURE_ID" });
    featureId = parsed.data;
  } else {
    const feature =
      catalog.features.find((f) => f.key === preferredKey) ??
      catalog.features.find((f) => f.key === fallbackKey) ??
      catalog.features.find((f) => f.defaultModelId === model.id) ??
      (catalog.features.length === 1 ? catalog.features[0] : undefined);
    if (!feature)
      throw new ServiceUnavailableException({
        code: "FEATURE_NOT_CONFIGURED",
      });
    featureId = feature.id;
  }

  return { accountId, featureId, modelId: model.id, model };
}
