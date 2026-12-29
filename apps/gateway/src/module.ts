import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  HttpException,
  Module,
  Post,
  Query,
  Req,
  Res,
  Inject,
  Injectable,
  OnModuleInit,
  OnModuleDestroy,
  UnauthorizedException,
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
} from "@nestjs/common";
import type { FastifyReply, FastifyRequest } from "fastify";
import { createHash, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { z } from "zod";
import { BillingHttpError } from "@billing/client";
import {
  byokModeSchema,
  getAiProviderCostMode,
  isGatewayModelExecutable,
  wsTicketChannelSchema,
  type ByokMode,
  type GatewayCatalog,
} from "@billing/contracts";
import { getGatewayConfig, parseGatewayServiceApiKeys } from "./config.js";
import { GatewayAuthService, type GatewayAuthContext } from "./auth.js";
import { InternalBillingClient } from "./internal-client.js";
import { WsTicketService } from "./ws-ticket.js";
import { CommitOutbox } from "./outbox.js";
import { CredentialCache } from "./credential-cache.js";
import {
  executeLlm,
  generate,
  ProviderRejected,
  streamLlm,
  type ProviderConfigsMap,
} from "./generation.js";
import {
  estimateOpenAiInputTokens,
  formatOpenAiUsage,
  formatSseChunk,
  mapFinishReason,
  openAiChatRequestSchema,
  toAiToolChoice,
  toAiTools,
  toModelMessages,
  toProviderOptions,
  type OpenAiChatRequest,
} from "./openai-chat.js";
import type { MeteredUsagePayload } from "./provider-usage.js";
import {
  extractDeepgramApiKey,
  handleDeepgramBatchHttp,
} from "./stt-deepgram.js";

const DEFAULT_CHAT_MAX_OUTPUT_TOKENS = 4096;

const CATALOG_CACHE_TTL_MS = 30_000;

function rethrowBillingError(error: unknown): never {
  if (error instanceof HttpException) throw error;
  if (error instanceof BillingHttpError) {
    if (error.status === 401)
      throw new UnauthorizedException({
        code: error.code ?? "INVALID_API_KEY",
      });
    if (error.status === 402)
      throw new HttpException(
        { code: error.code ?? "INSUFFICIENT_CREDITS" },
        402,
      );
    if (error.status === 403)
      throw new HttpException(
        { code: error.code ?? "ENTITLEMENT_DENIED" },
        403,
      );
    if (error.status === 429)
      throw new HttpException({ code: error.code ?? "LIMIT_EXCEEDED" }, 429);
    if (error.status === 400 || error.status === 404 || error.status === 409)
      throw new HttpException(
        { code: error.code ?? "BILLING_REJECTED" },
        error.status,
      );
  }
  if (error instanceof Error) {
    const match = /^Billing HTTP (\d{3})$/.exec(error.message);
    if (match) {
      const status = Number(match[1]);
      if (status === 401)
        throw new UnauthorizedException({ code: "INVALID_API_KEY" });
      if (status === 402)
        throw new HttpException({ code: "INSUFFICIENT_CREDITS" }, 402);
      if (status === 403)
        throw new HttpException({ code: "ENTITLEMENT_DENIED" }, 403);
      if (status === 429)
        throw new HttpException({ code: "LIMIT_EXCEEDED" }, 429);
      if (status === 400 || status === 404 || status === 409)
        throw new HttpException({ code: "BILLING_REJECTED" }, status);
    }
  }
  throw error;
}

@Injectable()
export class GatewayService implements OnModuleInit, OnModuleDestroy {
  readonly cfg = getGatewayConfig();
  readonly billing = new InternalBillingClient(this.cfg.BILLING_API_URL, () =>
    parseGatewayServiceApiKeys(),
  );
  readonly auth = new GatewayAuthService(this.billing, {
    host: this.cfg.REDIS_HOST,
    port: this.cfg.REDIS_PORT,
  });
  readonly wsTickets = new WsTicketService({
    host: this.cfg.REDIS_HOST,
    port: this.cfg.REDIS_PORT,
  });
  readonly pool = new Pool({ connectionString: this.cfg.DATABASE_URL });
  readonly outbox = new CommitOutbox(this.pool, this.billing);
  readonly credentialCache = new CredentialCache(this.billing, {
    host: this.cfg.REDIS_HOST,
    port: this.cfg.REDIS_PORT,
  });
  timer?: ReturnType<typeof setInterval>;
  private catalogCache = new Map<
    string,
    { data: GatewayCatalog; expiresAt: number }
  >();

  private async getCatalog(productId: string): Promise<GatewayCatalog> {
    const now = Date.now();
    const cached = this.catalogCache.get(productId);
    if (cached && cached.expiresAt > now) {
      return cached.data;
    }
    const data = await this.billing
      .catalogModels(productId)
      .catch(rethrowBillingError);
    this.catalogCache.set(productId, {
      data,
      expiresAt: now + CATALOG_CACHE_TTL_MS,
    });
    return data;
  }

  async onModuleInit() {
    await this.outbox.initialize();
    await this.auth.start();
    await this.wsTickets.start();
    await this.credentialCache.start();
    this.timer = setInterval(() => {
      void this.outbox.flush().catch(() => undefined);
    }, 2000);
  }

  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    await this.auth.close();
    await this.wsTickets.close();
    await this.credentialCache.close();
    await this.pool.end();
  }

  private envProviderKeys(): Record<string, string | undefined> {
    return {
      google: this.cfg.GEMINI_API_KEY,
      openrouter: this.cfg.OPENROUTER_API_KEY,
      openai: this.cfg.OPENAI_API_KEY,
      anthropic: this.cfg.ANTHROPIC_API_KEY,
      deepseek: this.cfg.DEEPSEEK_API_KEY,
      deepgram: this.cfg.DEEPGRAM_API_KEY,
      groq: this.cfg.GROQ_API_KEY,
    };
  }

  rethrowBilling(error: unknown): never {
    return rethrowBillingError(error);
  }

  async resolveExecutionContext(
    authContext: GatewayAuthContext,
    accountId: string,
    provider: string,
    byokMode?: ByokMode,
    transientByokKey?: string,
  ): Promise<{
    mode: "byok" | "platform";
    keys: Record<string, string | undefined>;
    configs: ProviderConfigsMap;
  }> {
    const trimmedTransient = transientByokKey?.trim() || undefined;
    const effectiveMode: ByokMode =
      byokMode ?? (trimmedTransient ? "byok" : "platform");

    if (effectiveMode === "byok" || effectiveMode === "auto") {
      const { entitlements } = await this.billing
        .entitlements(authContext.productId, accountId)
        .catch(rethrowBillingError);
      const allowed = entitlements["byok.allowed"] === true;
      if (!allowed) {
        if (effectiveMode === "byok" || trimmedTransient) {
          throw new ForbiddenException({ code: "BYOK_NOT_ALLOWED" });
        }
      } else {
        if (trimmedTransient) {
          return {
            mode: "byok",
            keys: { [provider]: trimmedTransient },
            configs: {},
          };
        }
        const stored = await this.credentialCache
          .getAccountCredential(authContext.productId, accountId, provider)
          .catch(rethrowBillingError);
        if (stored) {
          const safeConfig = stored.config
            ? {
                ...(stored.config.organizationId
                  ? { organizationId: stored.config.organizationId }
                  : {}),
                ...(stored.config.region
                  ? { region: stored.config.region }
                  : {}),
              }
            : undefined;
          return {
            mode: "byok",
            keys: { [provider]: stored.apiKey },
            configs:
              safeConfig && Object.keys(safeConfig).length > 0
                ? { [provider]: safeConfig }
                : {},
          };
        }
        if (effectiveMode === "byok") {
          throw new BadRequestException({ code: "BYOK_KEY_NOT_CONFIGURED" });
        }
      }
    }

    const platform = await this.credentialCache.getPlatformCredentials(
      authContext.productId,
      this.envProviderKeys(),
    );
    if (!platform.keys[provider]) {
      throw new ServiceUnavailableException({
        code: "PROVIDER_NOT_CONFIGURED",
      });
    }
    return {
      mode: "platform",
      keys: platform.keys,
      configs: platform.configs,
    };
  }

  private mapByokProviderError(error: unknown): {
    status: number;
    code: string;
  } {
    if (error instanceof ProviderRejected) {
      if (error.status === 401 || error.status === 403) {
        return { status: 401, code: "BYOK_PROVIDER_AUTH_FAILED" };
      }
      if (error.status === 429) {
        return { status: 429, code: "BYOK_PROVIDER_QUOTA_EXCEEDED" };
      }
    }
    return { status: 503, code: "PROVIDER_FAILED" };
  }

  async recordByokUsageDurable(
    authContext: GatewayAuthContext,
    key: string,
    payload: Parameters<InternalBillingClient["recordByokUsage"]>[1],
  ) {
    const outboxKey = `byok:${key}`;
    const enrichedPayload = {
      ...payload,
      ...(authContext.actorId && !payload.actorId
        ? { actorId: authContext.actorId }
        : {}),
    };
    const fingerprint = createHash("sha256")
      .update(
        JSON.stringify({
          productId: authContext.productId,
          payload: enrichedPayload,
        }),
      )
      .digest("hex");
    try {
      await this.outbox.enqueueStandalone(
        outboxKey,
        fingerprint,
        {
          action: "byok_usage",
          idempotencyKey: key,
          payload: enrichedPayload,
        },
        { recorded: true },
        authContext.productId,
      );
      void this.outbox.flush().catch(() => undefined);
    } catch {
      await this.billing
        .recordByokUsage(authContext.productId, enrichedPayload, key)
        .catch(() => undefined);
    }
  }

  async listModels(
    authContext: GatewayAuthContext,
    kindFilter: "llm" | "stt" | "all" = "llm",
  ) {
    const catalog = await this.getCatalog(authContext.productId);
    const { keys } = await this.credentialCache.getPlatformCredentials(
      authContext.productId,
      this.envProviderKeys(),
    );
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
            tools: model.canUseTools,
            reasoning: model.supportsReasoning || model.variant === "reasoning",
          },
        })),
    };
  }

  resolveAccountId(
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
      this.cfg.NODE_ENV !== "production" &&
      this.cfg.DEV_ACCOUNT_ENABLED &&
      this.cfg.DEV_ACCOUNT_ID
    ) {
      const parsed = z.uuid().safeParse(this.cfg.DEV_ACCOUNT_ID);
      if (!parsed.success)
        throw new ServiceUnavailableException({
          code: "INVALID_DEV_ACCOUNT_ID",
        });
      return parsed.data;
    }
    throw new BadRequestException({ code: "ACCOUNT_REQUIRED" });
  }

  async resolveSttTarget(
    authContext: GatewayAuthContext,
    provider: string,
    requestedModel: string | undefined,
    headerAccountId?: string,
    headerFeatureId?: string,
    options?: {
      allowLlmFallback?: boolean;
      preferredFeatureKey?: "stt.live" | "stt.transcribe";
    },
  ) {
    const accountId = this.resolveAccountId(authContext, headerAccountId);
    const catalog = await this.getCatalog(authContext.productId);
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
          (m) =>
            `${m.provider}/${m.model}:${m.variant}` === normalizedRequested,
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

  private async resolveChatTarget(
    authContext: GatewayAuthContext,
    requestedModel: string,
    headerAccountId?: string,
    headerFeatureId?: string,
  ) {
    const accountId = this.resolveAccountId(authContext, headerAccountId);

    const catalog = await this.getCatalog(authContext.productId);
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

  async call(
    authContext: GatewayAuthContext,
    key: string,
    input: {
      accountId: string;
      featureId: string;
      modelId?: string;
      byokMode?: ByokMode;
      messages: { role: "user" | "assistant"; content: string }[];
      maxOutputTokens: number;
    },
    headers?: { byokMode?: ByokMode; byokApiKey?: string },
  ) {
    const productId = authContext.productId;
    // In User JWT / PAT / WS-ticket modes, body accountId cannot override the
    // account bound to the verified credential.
    const accountId = authContext.accountId ?? input.accountId;
    const effectiveInput = { ...input, accountId };
    const catalog = await this.getCatalog(productId);

    const requestedByokMode = input.byokMode ?? headers?.byokMode;
    const requestedByokKey = headers?.byokApiKey;

    if (
      requestedByokMode === "byok" ||
      requestedByokMode === "auto" ||
      requestedByokKey
    ) {
      const targetModel = input.modelId
        ? catalog.models.find((m) => m.id === input.modelId)
        : (() => {
            const feature = catalog.features.find(
              (f) => f.id === input.featureId,
            );
            return feature?.defaultModelId
              ? catalog.models.find((m) => m.id === feature.defaultModelId)
              : undefined;
          })();
      if (!targetModel) {
        throw new BadRequestException({ code: "MODEL_NOT_FOUND" });
      }
      const execCtx = await this.resolveExecutionContext(
        authContext,
        accountId,
        targetModel.provider,
        requestedByokMode,
        requestedByokKey,
      );
      if (execCtx.mode === "byok") {
        await this.billing
          .authorizeByok(productId, {
            accountId,
            featureId: input.featureId,
            modelId: targetModel.id,
            ...(authContext.actorId ? { actorId: authContext.actorId } : {}),
          })
          .catch(rethrowBillingError);
        let result;
        try {
          result = await generate(
            targetModel,
            input.messages,
            input.maxOutputTokens,
            execCtx.keys,
            fetch,
            undefined,
            execCtx.configs,
          );
        } catch (error) {
          await this.recordByokUsageDurable(authContext, key, {
            accountId,
            featureId: input.featureId,
            modelId: targetModel.id,
            meters: {},
            status: "error",
          });
          const mapped = this.mapByokProviderError(error);
          throw new HttpException({ code: mapped.code }, mapped.status);
        }
        await this.recordByokUsageDurable(authContext, key, {
          accountId,
          featureId: input.featureId,
          modelId: targetModel.id,
          meters: result.usage.meters,
          ...(result.usage.rawUsage ? { rawUsage: result.usage.rawUsage } : {}),
          status: "ok",
        });
        return result.response;
      }
    }

    const fingerprint = createHash("sha256")
      .update(JSON.stringify({ productId, input: effectiveInput }))
      .digest("hex");
    const existing = await this.pool.query(
      `SELECT fingerprint,response FROM gateway.commit_outbox WHERE request_key=$1`,
      [key],
    );
    if (existing.rows[0]) {
      if (existing.rows[0].fingerprint !== fingerprint)
        throw new ConflictException({ code: "IDEMPOTENCY_CONFLICT" });
      if (existing.rows[0].response) {
        if (existing.rows[0].response.error)
          throw new ServiceUnavailableException({ code: "PROVIDER_FAILED" });
        return existing.rows[0].response as unknown;
      }
      throw new ConflictException({ code: "REQUEST_IN_PROGRESS" });
    }
    const estimatedInput =
      input.messages.reduce((n, m) => n + Buffer.byteLength(m.content), 0) +
      input.messages.length * 32;
    const { hold, model } = await this.billing
      .reserveMetered(
        productId,
        {
          accountId,
          featureId: input.featureId,
          ...(input.modelId ? { modelId: input.modelId } : {}),
          ...(authContext.actorId ? { actorId: authContext.actorId } : {}),
          meters: {
            input_tokens: String(estimatedInput),
            output_tokens: String(input.maxOutputTokens),
          },
        },
        key,
      )
      .catch(rethrowBillingError);
    const platform = await this.credentialCache.getPlatformCredentials(
      productId,
      this.envProviderKeys(),
    );
    const prior = await this.outbox.begin(key, fingerprint, hold.id, productId);
    if (!prior.created) {
      if (prior.response) {
        if ((prior.response as { error?: unknown }).error)
          throw new ServiceUnavailableException({ code: "PROVIDER_FAILED" });
        return prior.response;
      }
      throw new ConflictException({ code: "REQUEST_IN_PROGRESS" });
    }
    let result;
    let captured = false;
    let capturedUsage: MeteredUsagePayload | undefined;
    try {
      result = await generate(
        model,
        input.messages,
        input.maxOutputTokens,
        platform.keys,
        fetch,
        async (usage) => {
          capturedUsage = usage;
          await this.outbox.enqueue(
            key,
            {
              holdId: hold.id,
              action: "commit",
              usage,
            },
            null,
          );
          captured = true;
        },
        platform.configs,
      );
    } catch (error) {
      if (capturedUsage)
        await this.outbox.enqueue(
          key,
          {
            holdId: hold.id,
            action: "commit",
            usage: { ...capturedUsage, status: "partial" },
          },
          { error: { code: "PROVIDER_FAILED" } },
        );
      if (!captured && error instanceof ProviderRejected)
        await this.outbox.enqueue(
          key,
          {
            holdId: hold.id,
            action: "commit",
            usage: {
              meters: {},
              status: "error",
              ...(getAiProviderCostMode(model.provider) === "provider_cost"
                ? { providerCostNanos: "0" }
                : {}),
            },
          },
          { error: { code: "PROVIDER_FAILED" } },
        );
      else if (!captured)
        await this.billing
          .reportDiscrepancy(productId, hold.id, "provider_outcome_unknown")
          .catch(() => undefined);
      throw new ServiceUnavailableException({ code: "PROVIDER_FAILED" });
    }
    await this.outbox.enqueue(
      key,
      { holdId: hold.id, action: "commit", usage: result.usage },
      result.response,
    );
    void this.outbox.flush().catch(() => undefined);
    return result.response;
  }

  async chatCompletion(
    authContext: GatewayAuthContext,
    key: string,
    input: OpenAiChatRequest,
    headers: {
      accountId?: string;
      featureId?: string;
      byokMode?: ByokMode;
      byokApiKey?: string;
    },
  ) {
    const productId = authContext.productId;
    const {
      accountId,
      featureId,
      modelId,
      model: targetModel,
    } = await this.resolveChatTarget(
      authContext,
      input.model,
      headers.accountId,
      headers.featureId,
    );
    const execCtx = await this.resolveExecutionContext(
      authContext,
      accountId,
      targetModel.provider,
      headers.byokMode,
      headers.byokApiKey,
    );

    const maxOutputTokens =
      input.max_completion_tokens ?? input.max_tokens ?? undefined;
    const { system, messages, hasImages } = toModelMessages(input.messages);
    const tools = toAiTools(input.tools);
    const toolChoice = toAiToolChoice(input.tool_choice);
    const providerOptions = toProviderOptions(targetModel.provider, input);

    if (execCtx.mode === "byok") {
      await this.billing
        .authorizeByok(productId, {
          accountId,
          featureId,
          modelId: targetModel.id,
          ...(authContext.actorId ? { actorId: authContext.actorId } : {}),
        })
        .catch(rethrowBillingError);
      let result;
      try {
        result = await executeLlm(
          targetModel,
          {
            ...(system ? { system } : {}),
            messages,
            hasImages,
            ...(input.temperature !== undefined
              ? { temperature: input.temperature }
              : {}),
            ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
            ...(tools ? { tools } : {}),
            ...(toolChoice ? { toolChoice } : {}),
            ...(providerOptions ? { providerOptions } : {}),
            ...(input.response_format
              ? { responseFormat: input.response_format }
              : {}),
          },
          execCtx.keys,
          fetch,
          undefined,
          execCtx.configs,
        );
      } catch (error) {
        await this.recordByokUsageDurable(authContext, key, {
          accountId,
          featureId,
          modelId,
          meters: {},
          status: "error",
        });
        const mapped = this.mapByokProviderError(error);
        throw new HttpException({ code: mapped.code }, mapped.status);
      }

      const completion = {
        id: `chatcmpl-${randomUUID().replace(/-/g, "")}`,
        object: "chat.completion" as const,
        created: Math.floor(Date.now() / 1000),
        model: input.model,
        choices: [
          {
            index: 0,
            message: {
              role: "assistant" as const,
              content: result.text || (result.toolCalls.length ? null : ""),
              ...(result.reasoning
                ? { reasoning_content: result.reasoning }
                : {}),
              ...(result.toolCalls.length
                ? {
                    tool_calls: result.toolCalls.map((tc) => ({
                      id: tc.toolCallId,
                      type: "function" as const,
                      function: {
                        name: tc.toolName,
                        arguments: JSON.stringify(tc.args ?? {}),
                      },
                    })),
                  }
                : {}),
            },
            finish_reason: mapFinishReason(result.finishReason),
          },
        ],
        usage: formatOpenAiUsage(result.usage.meters),
      };

      await this.recordByokUsageDurable(authContext, key, {
        accountId,
        featureId,
        modelId,
        meters: result.usage.meters,
        ...(result.usage.rawUsage ? { rawUsage: result.usage.rawUsage } : {}),
        status: "ok",
      });
      return completion;
    }

    const fingerprint = createHash("sha256")
      .update(
        JSON.stringify({ productId, accountId, featureId, modelId, input }),
      )
      .digest("hex");
    const existing = await this.pool.query(
      `SELECT fingerprint,response FROM gateway.commit_outbox WHERE request_key=$1`,
      [key],
    );
    if (existing.rows[0]) {
      if (existing.rows[0].fingerprint !== fingerprint)
        throw new ConflictException({ code: "IDEMPOTENCY_CONFLICT" });
      if (existing.rows[0].response) {
        if (existing.rows[0].response.error)
          throw new ServiceUnavailableException({ code: "PROVIDER_FAILED" });
        return existing.rows[0].response as unknown;
      }
      throw new ConflictException({ code: "REQUEST_IN_PROGRESS" });
    }

    const reserveOutputTokens =
      maxOutputTokens ?? DEFAULT_CHAT_MAX_OUTPUT_TOKENS;
    const estimatedInput = estimateOpenAiInputTokens(input);

    const { hold, model } = await this.billing
      .reserveMetered(
        productId,
        {
          accountId,
          featureId,
          modelId,
          ...(authContext.actorId ? { actorId: authContext.actorId } : {}),
          meters: {
            input_tokens: String(estimatedInput),
            output_tokens: String(reserveOutputTokens),
          },
        },
        key,
      )
      .catch(rethrowBillingError);

    const prior = await this.outbox.begin(key, fingerprint, hold.id, productId);
    if (!prior.created) {
      if (prior.response) {
        if ((prior.response as { error?: unknown }).error)
          throw new ServiceUnavailableException({ code: "PROVIDER_FAILED" });
        return prior.response;
      }
      throw new ConflictException({ code: "REQUEST_IN_PROGRESS" });
    }

    let captured = false;
    let capturedUsage: MeteredUsagePayload | undefined;
    let result;
    try {
      result = await executeLlm(
        model,
        {
          ...(system ? { system } : {}),
          messages,
          hasImages,
          ...(input.temperature !== undefined
            ? { temperature: input.temperature }
            : {}),
          ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
          ...(tools ? { tools } : {}),
          ...(toolChoice ? { toolChoice } : {}),
          ...(providerOptions ? { providerOptions } : {}),
          ...(input.response_format
            ? { responseFormat: input.response_format }
            : {}),
        },
        execCtx.keys,
        fetch,
        async (usage) => {
          capturedUsage = usage;
          await this.outbox.enqueue(
            key,
            { holdId: hold.id, action: "commit", usage },
            null,
          );
          captured = true;
        },
        execCtx.configs,
      );
    } catch (error) {
      if (capturedUsage) {
        await this.outbox.enqueue(
          key,
          {
            holdId: hold.id,
            action: "commit",
            usage: { ...capturedUsage, status: "partial" },
          },
          { error: { code: "PROVIDER_FAILED" } },
        );
      } else if (!captured && error instanceof ProviderRejected) {
        await this.outbox.enqueue(
          key,
          {
            holdId: hold.id,
            action: "commit",
            usage: {
              meters: {},
              status: "error",
              ...(getAiProviderCostMode(model.provider) === "provider_cost"
                ? { providerCostNanos: "0" }
                : {}),
            },
          },
          { error: { code: "PROVIDER_FAILED" } },
        );
      } else if (!captured) {
        await this.billing
          .reportDiscrepancy(productId, hold.id, "provider_outcome_unknown")
          .catch(() => undefined);
      }
      void this.outbox.flush().catch(() => undefined);
      throw new ServiceUnavailableException({ code: "PROVIDER_FAILED" });
    }

    const completion = {
      id: `chatcmpl-${randomUUID().replace(/-/g, "")}`,
      object: "chat.completion" as const,
      created: Math.floor(Date.now() / 1000),
      model: input.model,
      choices: [
        {
          index: 0,
          message: {
            role: "assistant" as const,
            content: result.text || (result.toolCalls.length ? null : ""),
            ...(result.reasoning
              ? { reasoning_content: result.reasoning }
              : {}),
            ...(result.toolCalls.length
              ? {
                  tool_calls: result.toolCalls.map((tc) => ({
                    id: tc.toolCallId,
                    type: "function" as const,
                    function: {
                      name: tc.toolName,
                      arguments: JSON.stringify(tc.args ?? {}),
                    },
                  })),
                }
              : {}),
          },
          finish_reason: mapFinishReason(result.finishReason),
        },
      ],
      usage: formatOpenAiUsage(result.usage.meters),
    };

    await this.outbox.enqueue(
      key,
      { holdId: hold.id, action: "commit", usage: result.usage },
      completion,
    );
    void this.outbox.flush().catch(() => undefined);
    return completion;
  }

  async streamChatCompletion(
    authContext: GatewayAuthContext,
    key: string,
    input: OpenAiChatRequest,
    headers: {
      accountId?: string;
      featureId?: string;
      byokMode?: ByokMode;
      byokApiKey?: string;
    },
    req: FastifyRequest,
    reply: FastifyReply,
  ) {
    const productId = authContext.productId;
    const {
      accountId,
      featureId,
      modelId,
      model: targetModel,
    } = await this.resolveChatTarget(
      authContext,
      input.model,
      headers.accountId,
      headers.featureId,
    );
    const execCtx = await this.resolveExecutionContext(
      authContext,
      accountId,
      targetModel.provider,
      headers.byokMode,
      headers.byokApiKey,
    );
    const isByok = execCtx.mode === "byok";
    const fingerprint = createHash("sha256")
      .update(
        JSON.stringify({ productId, accountId, featureId, modelId, input }),
      )
      .digest("hex");

    const maxOutputTokens =
      input.max_completion_tokens ?? input.max_tokens ?? undefined;
    const reserveOutputTokens =
      maxOutputTokens ?? DEFAULT_CHAT_MAX_OUTPUT_TOKENS;
    const estimatedInput = estimateOpenAiInputTokens(input);

    let hold: { id: string } | undefined;
    let model: {
      id: string;
      provider: string;
      model: string;
      variant: string;
      kind: string;
    } = targetModel;
    if (isByok) {
      await this.billing
        .authorizeByok(productId, {
          accountId,
          featureId,
          modelId: targetModel.id,
          ...(authContext.actorId ? { actorId: authContext.actorId } : {}),
        })
        .catch(rethrowBillingError);
    } else {
      const reserved = await this.billing
        .reserveMetered(
          productId,
          {
            accountId,
            featureId,
            modelId,
            ...(authContext.actorId ? { actorId: authContext.actorId } : {}),
            meters: {
              input_tokens: String(estimatedInput),
              output_tokens: String(reserveOutputTokens),
            },
          },
          key,
        )
        .catch(rethrowBillingError);
      hold = reserved.hold;
      model = reserved.model;

      const prior = await this.outbox.begin(
        key,
        fingerprint,
        hold.id,
        productId,
      );
      if (!prior.created) {
        throw new ConflictException({ code: "REQUEST_IN_PROGRESS" });
      }
    }

    const { system, messages, hasImages } = toModelMessages(input.messages);
    const tools = toAiTools(input.tools);
    const toolChoice = toAiToolChoice(input.tool_choice);
    const providerOptions = toProviderOptions(model.provider, input);

    const abortController = new AbortController();
    const onClose = () => {
      if (!reply.raw.writableEnded) abortController.abort();
    };
    req.raw.on("close", onClose);

    const corsOrigin =
      this.cfg.GATEWAY_CORS_ORIGIN ??
      (this.cfg.NODE_ENV !== "production" && this.cfg.DEV_ACCOUNT_ENABLED
        ? "*"
        : undefined);

    let streamStarted = false;
    const beginStreamResponse = () => {
      if (streamStarted) return;
      streamStarted = true;
      reply.hijack();
      reply.raw.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        ...(corsOrigin ? { "Access-Control-Allow-Origin": corsOrigin } : {}),
      });
    };

    const completionId = `chatcmpl-${randomUUID().replace(/-/g, "")}`;
    const created = Math.floor(Date.now() / 1000);
    let sentRole = false;
    let toolIndex = 0;
    let captured = false;
    let capturedUsage: MeteredUsagePayload | undefined;

    const writeChunk = (payload: unknown) => {
      beginStreamResponse();
      if (!reply.raw.destroyed && !reply.raw.writableEnded) {
        reply.raw.write(formatSseChunk(payload));
      }
    };

    const ensureRoleChunk = () => {
      if (sentRole) return;
      sentRole = true;
      writeChunk({
        id: completionId,
        object: "chat.completion.chunk",
        created,
        model: input.model,
        choices: [
          { index: 0, delta: { role: "assistant" }, finish_reason: null },
        ],
      });
    };

    try {
      const stream = streamLlm(
        model,
        {
          ...(system ? { system } : {}),
          messages,
          hasImages,
          ...(input.temperature !== undefined
            ? { temperature: input.temperature }
            : {}),
          ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
          ...(tools ? { tools } : {}),
          ...(toolChoice ? { toolChoice } : {}),
          ...(providerOptions ? { providerOptions } : {}),
          abortSignal: abortController.signal,
        },
        execCtx.keys,
        fetch,
        async (usage) => {
          capturedUsage = usage;
          if (!isByok && hold) {
            await this.outbox.enqueue(
              key,
              { holdId: hold.id, action: "commit", usage },
              { streamed: true },
            );
          }
          captured = true;
        },
        execCtx.configs,
      );

      let finalUsage: MeteredUsagePayload | undefined;
      while (true) {
        const next = await stream.next();
        if (next.done) {
          finalUsage = next.value;
          break;
        }
        const part = next.value;
        switch (part.type) {
          case "text-delta":
            ensureRoleChunk();
            writeChunk({
              id: completionId,
              object: "chat.completion.chunk",
              created,
              model: input.model,
              choices: [
                {
                  index: 0,
                  delta: { content: part.text },
                  finish_reason: null,
                },
              ],
            });
            break;
          case "reasoning-delta":
            ensureRoleChunk();
            writeChunk({
              id: completionId,
              object: "chat.completion.chunk",
              created,
              model: input.model,
              choices: [
                {
                  index: 0,
                  delta: { reasoning_content: part.text },
                  finish_reason: null,
                },
              ],
            });
            break;
          case "tool-call":
            ensureRoleChunk();
            writeChunk({
              id: completionId,
              object: "chat.completion.chunk",
              created,
              model: input.model,
              choices: [
                {
                  index: 0,
                  delta: {
                    tool_calls: [
                      {
                        index: toolIndex++,
                        id: part.toolCallId,
                        type: "function",
                        function: {
                          name: part.toolName,
                          arguments: JSON.stringify(part.args ?? {}),
                        },
                      },
                    ],
                  },
                  finish_reason: null,
                },
              ],
            });
            break;
          case "finish":
            ensureRoleChunk();
            writeChunk({
              id: completionId,
              object: "chat.completion.chunk",
              created,
              model: input.model,
              choices: [
                {
                  index: 0,
                  delta: {},
                  finish_reason: mapFinishReason(part.finishReason),
                },
              ],
            });
            break;
          default:
            break;
        }
      }

      if (finalUsage) {
        if (isByok) {
          await this.recordByokUsageDurable(authContext, key, {
            accountId,
            featureId,
            modelId,
            meters: finalUsage.meters,
            ...(finalUsage.rawUsage ? { rawUsage: finalUsage.rawUsage } : {}),
            status: "ok",
          });
        } else if (hold) {
          await this.outbox.enqueue(
            key,
            { holdId: hold.id, action: "commit", usage: finalUsage },
            { streamed: true },
          );
        }
        if (input.stream_options?.include_usage !== false) {
          writeChunk({
            id: completionId,
            object: "chat.completion.chunk",
            created,
            model: input.model,
            choices: [],
            usage: formatOpenAiUsage(finalUsage.meters),
          });
        }
      }
      beginStreamResponse();
      if (!reply.raw.destroyed && !reply.raw.writableEnded) {
        reply.raw.write("data: [DONE]\n\n");
      }
    } catch (error) {
      if (isByok) {
        await this.recordByokUsageDurable(authContext, key, {
          accountId,
          featureId,
          modelId,
          meters: capturedUsage?.meters ?? {},
          ...(capturedUsage?.rawUsage
            ? { rawUsage: capturedUsage.rawUsage }
            : {}),
          status: capturedUsage ? "partial" : "error",
        });
        const mapped = this.mapByokProviderError(error);
        if (!streamStarted) {
          throw new HttpException({ code: mapped.code }, mapped.status);
        }
        writeChunk({
          error: {
            message: mapped.code,
            code: mapped.code,
          },
        });
      } else if (hold) {
        if (capturedUsage) {
          await this.outbox.enqueue(
            key,
            {
              holdId: hold.id,
              action: "commit",
              usage: { ...capturedUsage, status: "partial" },
            },
            { error: { code: "PROVIDER_FAILED" } },
          );
        } else if (!captured && error instanceof ProviderRejected) {
          await this.outbox.enqueue(
            key,
            {
              holdId: hold.id,
              action: "commit",
              usage: {
                meters: {},
                status: "error",
                ...(getAiProviderCostMode(model.provider) === "provider_cost"
                  ? { providerCostNanos: "0" }
                  : {}),
              },
            },
            { error: { code: "PROVIDER_FAILED" } },
          );
        } else if (!captured) {
          await this.billing
            .reportDiscrepancy(productId, hold.id, "provider_outcome_unknown")
            .catch(() => undefined);
        }
        if (!streamStarted) {
          if (error instanceof ProviderRejected) {
            const status =
              error.status && error.status >= 400 && error.status < 600
                ? error.status
                : 503;
            throw new HttpException(
              { code: "PROVIDER_FAILED", message: error.message },
              status,
            );
          }
          throw new ServiceUnavailableException({ code: "PROVIDER_FAILED" });
        }
        writeChunk({
          error: {
            message: "Provider request failed",
            code: "PROVIDER_FAILED",
          },
        });
      } else if (!streamStarted) {
        throw error;
      }
    } finally {
      req.raw.off("close", onClose);
      if (!isByok) {
        void this.outbox.flush().catch(() => undefined);
      }
      if (streamStarted && !reply.raw.destroyed && !reply.raw.writableEnded) {
        reply.raw.end();
      }
    }
  }
}

const wsTicketRequestSchema = z
  .object({
    channel: wsTicketChannelSchema,
  })
  .strict();

@Controller()
export class GatewayController {
  constructor(@Inject(GatewayService) readonly service: GatewayService) {}

  private extractBearerToken(auth: string | undefined): string {
    if (!auth?.startsWith("Bearer ")) {
      throw new UnauthorizedException({ code: "INVALID_API_KEY" });
    }
    const token = auth.slice(7).trim();
    if (!token) {
      throw new UnauthorizedException({ code: "INVALID_API_KEY" });
    }
    return token;
  }

  private async authenticate(
    auth: string | undefined,
    productCodeHeader?: string,
  ): Promise<GatewayAuthContext> {
    const token = this.extractBearerToken(auth);
    return this.service.auth.authenticate(token, { productCodeHeader });
  }

  @Get("health")
  health() {
    return { status: "ok", service: "gateway" };
  }

  @Post("ws-ticket")
  @HttpCode(200)
  async createWsTicket(
    @Headers("authorization") auth: string | undefined,
    @Headers("x-billing-account-id") accountIdHeader: string | undefined,
    @Headers("x-billing-product-code") productCodeHeader: string | undefined,
    @Body() body: unknown,
  ) {
    const authContext = await this.authenticate(auth, productCodeHeader);
    const parsed = wsTicketRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
    const accountId = this.service.resolveAccountId(
      authContext,
      accountIdHeader,
    );
    return this.service.wsTickets.issue(
      authContext,
      accountId,
      parsed.data.channel,
    );
  }

  @Get("models")
  async models(
    @Headers("authorization") auth: string | undefined,
    @Headers("x-billing-product-code") productCodeHeader: string | undefined,
    @Query("kind") kindRaw: string | undefined,
  ) {
    const authContext = await this.authenticate(auth, productCodeHeader);
    let kindFilter: "llm" | "stt" | "all" = "llm";
    if (kindRaw !== undefined && kindRaw.trim() !== "") {
      const parsed = z
        .enum(["llm", "stt", "all"])
        .safeParse(kindRaw.trim().toLowerCase());
      if (!parsed.success) {
        throw new BadRequestException({ code: "INVALID_REQUEST" });
      }
      kindFilter = parsed.data;
    }
    return this.service.listModels(authContext, kindFilter);
  }

  @Post("stt/deepgram/v1/listen")
  @HttpCode(200)
  async deepgramBatchListen(
    @Headers("authorization") auth: string | undefined,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Headers("x-billing-account-id") accountId: string | undefined,
    @Headers("x-billing-feature-id") featureId: string | undefined,
    @Headers("x-billing-product-code") productCodeHeader: string | undefined,
    @Headers("x-billing-byok-mode") byokModeRaw: string | undefined,
    @Headers("x-byok-api-key") byokApiKey: string | undefined,
    @Headers("content-type") contentType: string | undefined,
    @Query() query: Record<string, string | string[] | undefined>,
    @Body() body: unknown,
  ) {
    const token = extractDeepgramApiKey(auth);
    const authContext = await this.service.auth.authenticate(token, {
      productCodeHeader,
    });
    if (
      idempotencyKey !== undefined &&
      !/^[a-zA-Z0-9_-]{1,120}$/.test(idempotencyKey)
    )
      throw new BadRequestException({ code: "INVALID_IDEMPOTENCY_KEY" });
    const byokMode = this.parseByokMode(byokModeRaw);
    const key = idempotencyKey ?? `dg_batch_${randomUUID().replace(/-/g, "")}`;
    return handleDeepgramBatchHttp(this.service, {
      authContext,
      idempotencyKey: key,
      query,
      contentType,
      body,
      accountId,
      featureId,
      byokMode,
      byokApiKey,
    });
  }

  private parseByokMode(raw: string | undefined): ByokMode | undefined {
    if (raw === undefined || raw.trim() === "") return undefined;
    const parsed = byokModeSchema.safeParse(raw.trim().toLowerCase());
    if (!parsed.success) {
      throw new BadRequestException({ code: "INVALID_BYOK_MODE" });
    }
    return parsed.data;
  }

  @Post("chat/completions")
  @HttpCode(200)
  async chatCompletions(
    @Headers("authorization") auth: string | undefined,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Headers("x-billing-account-id") accountId: string | undefined,
    @Headers("x-billing-feature-id") featureId: string | undefined,
    @Headers("x-billing-product-code") productCodeHeader: string | undefined,
    @Headers("x-billing-byok-mode") byokModeRaw: string | undefined,
    @Headers("x-byok-api-key") byokApiKey: string | undefined,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const authContext = await this.authenticate(auth, productCodeHeader);
    const parsed = openAiChatRequestSchema.safeParse(body);
    if (!parsed.success)
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    if (
      idempotencyKey !== undefined &&
      !/^[a-zA-Z0-9_-]{1,120}$/.test(idempotencyKey)
    )
      throw new BadRequestException({ code: "INVALID_IDEMPOTENCY_KEY" });
    const byokMode = this.parseByokMode(byokModeRaw);
    const key = idempotencyKey ?? `chat_${randomUUID().replace(/-/g, "")}`;
    if (parsed.data.stream) {
      await this.service.streamChatCompletion(
        authContext,
        key,
        parsed.data,
        { accountId, featureId, byokMode, byokApiKey },
        req,
        reply,
      );
      return;
    }
    return this.service.chatCompletion(authContext, key, parsed.data, {
      accountId,
      featureId,
      byokMode,
      byokApiKey,
    });
  }

  @Post("generate")
  async generate(
    @Headers("authorization") auth: string | undefined,
    @Headers("idempotency-key") key: string | undefined,
    @Headers("x-billing-product-code") productCodeHeader: string | undefined,
    @Headers("x-billing-byok-mode") byokModeRaw: string | undefined,
    @Headers("x-byok-api-key") byokApiKey: string | undefined,
    @Body() body: unknown,
  ) {
    const authContext = await this.authenticate(auth, productCodeHeader);
    const parsed = z
      .object({
        accountId: z.uuid(),
        featureId: z.uuid(),
        modelId: z.uuid().optional(),
        byokMode: byokModeSchema.optional(),
        messages: z
          .array(
            z
              .object({
                role: z.enum(["user", "assistant"]),
                content: z.string().min(1).max(100000),
              })
              .strict(),
          )
          .min(1)
          .max(100),
        maxOutputTokens: z.number().int().min(1).max(65536),
      })
      .strict()
      .safeParse(body);
    if (!parsed.success || !key || !/^[a-zA-Z0-9_-]{1,120}$/.test(key))
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    const byokMode = this.parseByokMode(byokModeRaw);
    return this.service.call(authContext, key, parsed.data, {
      byokMode,
      byokApiKey,
    });
  }
}

@Module({ providers: [GatewayService], controllers: [GatewayController] })
export class AppModule {}
