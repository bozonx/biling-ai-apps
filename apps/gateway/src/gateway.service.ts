import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  ServiceUnavailableException,
} from "@nestjs/common";
import type { FastifyReply, FastifyRequest } from "fastify";
import { createHash, randomUUID } from "node:crypto";
import { Pool } from "pg";
import {
  getAiProviderCostMode,
  type ByokMode,
  type GatewayCatalog,
} from "@billing/contracts";
import { getGatewayConfig, parseGatewayServiceApiKeys } from "./config.js";
import { GatewayAuthService, type GatewayAuthContext } from "./auth.js";
import { InternalBillingClient } from "./internal-client.js";
import { WsTicketService } from "./ws-ticket.js";
import { CommitOutbox } from "./outbox.js";
import { CredentialCache } from "./credential-cache.js";
import { TtlCache } from "./ttl-cache.js";
import { mapByokProviderError, rethrowBillingError } from "./billing-errors.js";
import { matchCorsOrigin, resolveCorsConfig } from "./cors.js";
import {
  listCatalogModels,
  resolveAccountId as resolveAccountIdFromCtx,
  resolveChatTarget as resolveChatTargetFromCatalog,
  resolveMtTarget as resolveMtTargetFromCatalog,
  resolveSttTarget as resolveSttTargetFromCatalog,
  resolveWebTarget as resolveWebTargetFromCatalog,
} from "./model-resolver.js";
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
  toAiToolChoice,
  toAiTools,
  toModelMessages,
  toProviderOptions,
  type OpenAiChatRequest,
} from "./openai-chat.js";
import type { MeteredUsagePayload } from "./provider-usage.js";

const DEFAULT_CHAT_MAX_OUTPUT_TOKENS = 4096;
const CATALOG_CACHE_TTL_MS = 30_000;

@Injectable()
export class GatewayService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(GatewayService.name);
  readonly cfg = getGatewayConfig();
  readonly billing = new InternalBillingClient(this.cfg.BILLING_API_URL, () =>
    parseGatewayServiceApiKeys(),
  );
  readonly auth = new GatewayAuthService(this.billing, {
    url: this.cfg.REDIS_URL,
    host: this.cfg.REDIS_HOST,
    port: this.cfg.REDIS_PORT,
  });
  readonly wsTickets = new WsTicketService({
    url: this.cfg.REDIS_URL,
    host: this.cfg.REDIS_HOST,
    port: this.cfg.REDIS_PORT,
  });
  readonly pool = new Pool({ connectionString: this.cfg.DATABASE_URL });
  readonly outbox = new CommitOutbox(this.pool, this.billing);
  readonly credentialCache = new CredentialCache(this.billing, {
    url: this.cfg.REDIS_URL,
    host: this.cfg.REDIS_HOST,
    port: this.cfg.REDIS_PORT,
  });
  timer?: ReturnType<typeof setInterval>;
  private readonly catalogCache = new TtlCache<string, GatewayCatalog>(
    CATALOG_CACHE_TTL_MS,
    1000,
  );

  private triggerFlush() {
    void this.outbox.flush().catch((error: unknown) => {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Outbox flush failed: ${msg}`);
    });
  }

  private async getCatalog(productId: string): Promise<GatewayCatalog> {
    const cached = this.catalogCache.get(productId);
    if (cached) {
      return cached;
    }
    const data = await this.billing
      .catalogModels(productId)
      .catch(rethrowBillingError);
    this.catalogCache.set(productId, data);
    return data;
  }

  async checkReady(): Promise<void> {
    await this.pool.query("SELECT 1");
  }

  async onModuleInit() {
    await this.outbox.initialize();
    await this.auth.start();
    await this.wsTickets.start();
    await this.credentialCache.start();
    this.timer = setInterval(() => {
      this.triggerFlush();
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
      deepl: this.cfg.DEEPL_API_KEY,
      google_translate: this.cfg.GOOGLE_TRANSLATE_API_KEY,
      jina: this.cfg.JINA_API_KEY,
      tavily: this.cfg.TAVILY_API_KEY,
      brave: this.cfg.BRAVE_API_KEY,
      serper: this.cfg.SERPER_API_KEY,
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
      this.triggerFlush();
    } catch {
      await this.billing
        .recordByokUsage(authContext.productId, enrichedPayload, key)
        .catch(() => undefined);
    }
  }

  async listModels(
    authContext: GatewayAuthContext,
    kindFilter: "llm" | "stt" | "mt" | "search" | "all" = "llm",
  ) {
    const catalog = await this.getCatalog(authContext.productId);
    const { keys } = await this.credentialCache.getPlatformCredentials(
      authContext.productId,
      this.envProviderKeys(),
    );
    return listCatalogModels(catalog, keys, kindFilter);
  }

  resolveAccountId(
    authContext: GatewayAuthContext,
    headerAccountId?: string,
  ): string {
    return resolveAccountIdFromCtx(this.cfg, authContext, headerAccountId);
  }

  async resolveMtTarget(
    authContext: GatewayAuthContext,
    requestedModel: string,
    headerAccountId?: string,
    headerFeatureId?: string,
  ) {
    const accountId = this.resolveAccountId(authContext, headerAccountId);
    const catalog = await this.getCatalog(authContext.productId);
    return resolveMtTargetFromCatalog(
      catalog,
      accountId,
      requestedModel,
      headerFeatureId,
    );
  }

  async resolveWebTarget(
    authContext: GatewayAuthContext,
    operation: "search" | "fetch",
    requestedModel?: string,
    headerAccountId?: string,
    headerFeatureId?: string,
  ) {
    const accountId = this.resolveAccountId(authContext, headerAccountId);
    const catalog = await this.getCatalog(authContext.productId);
    return resolveWebTargetFromCatalog(
      catalog,
      accountId,
      operation,
      requestedModel,
      headerFeatureId,
    );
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
    return resolveSttTargetFromCatalog(
      catalog,
      accountId,
      provider,
      requestedModel,
      headerFeatureId,
      options,
    );
  }

  private async resolveChatTarget(
    authContext: GatewayAuthContext,
    requestedModel: string,
    headerAccountId?: string,
    headerFeatureId?: string,
  ) {
    const accountId = this.resolveAccountId(authContext, headerAccountId);
    const catalog = await this.getCatalog(authContext.productId);
    return resolveChatTargetFromCatalog(
      catalog,
      accountId,
      requestedModel,
      headerFeatureId,
    );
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
          const mapped = mapByokProviderError(error);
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
    const existing = await this.outbox.findExisting(key);
    if (existing) {
      if (existing.fingerprint !== fingerprint)
        throw new ConflictException({ code: "IDEMPOTENCY_CONFLICT" });
      if (existing.response) {
        if ((existing.response as { error?: unknown }).error)
          throw new ServiceUnavailableException({ code: "PROVIDER_FAILED" });
        return existing.response;
      }
      throw new ConflictException({ code: "REQUEST_IN_PROGRESS" });
    }
    const estimatedInput =
      input.messages.reduce(
        (n, m) => n + Math.ceil(Buffer.byteLength(m.content) / 3),
        0,
      ) +
      input.messages.length * 12;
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
      this.triggerFlush();
      throw new ServiceUnavailableException({ code: "PROVIDER_FAILED" });
    }
    await this.outbox.enqueue(
      key,
      { holdId: hold.id, action: "commit", usage: result.usage },
      result.response,
    );
    this.triggerFlush();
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
        const mapped = mapByokProviderError(error);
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
    const existing = await this.outbox.findExisting(key);
    if (existing) {
      if (existing.fingerprint !== fingerprint)
        throw new ConflictException({ code: "IDEMPOTENCY_CONFLICT" });
      if (existing.response) {
        if ((existing.response as { error?: unknown }).error)
          throw new ServiceUnavailableException({ code: "PROVIDER_FAILED" });
        return existing.response;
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
      this.triggerFlush();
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
    this.triggerFlush();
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
      const existing = await this.outbox.findExisting(key);
      if (existing) {
        if (existing.fingerprint !== fingerprint) {
          throw new ConflictException({ code: "IDEMPOTENCY_CONFLICT" });
        }
        throw new ConflictException({ code: "REQUEST_IN_PROGRESS" });
      }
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

    const corsOrigin = matchCorsOrigin(
      resolveCorsConfig(this.cfg),
      req.headers.origin,
    );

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
        const mapped = mapByokProviderError(error);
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
        this.triggerFlush();
      }
      if (streamStarted && !reply.raw.destroyed && !reply.raw.writableEnded) {
        reply.raw.end();
      }
    }
  }
}
