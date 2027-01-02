import { ASYNC_PROVIDER_ADAPTERS, ProviderJobs } from "./provider-jobs.js";
import {
  beginMeteredExecution,
  clientDisconnected,
  executeOperation,
  requestFingerprint,
  runMeteredOperation,
  settleMeteredExecution,
  startHoldLease,
  UpstreamFailure,
} from "./execution.js";
import type { AiModelKind } from "@billing/contracts";
import { envProviderKeys } from "./config.js";
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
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
import { providerUsage, type MeteredUsagePayload } from "./provider-usage.js";

const DEFAULT_CHAT_MAX_OUTPUT_TOKENS = 4096;
const CATALOG_CACHE_TTL_MS = 30_000;

function mapLlmOperationError(error: unknown, byok: boolean) {
  return new UpstreamFailure(
    byok
      ? mapByokProviderError(error)
      : { status: 503, code: "PROVIDER_FAILED" },
    !(error instanceof ProviderRejected),
  );
}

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
  readonly providerJobs = new ProviderJobs(
    this.pool,
    this.billing,
    ASYNC_PROVIDER_ADAPTERS,
  );
  readonly outbox = new CommitOutbox(
    this.pool,
    this.billing,
    undefined,
    async (productId, generationId) => {
      const { keys } = await this.credentialCache.getPlatformCredentials(
        productId,
        this.envProviderKeys(),
      );
      if (!keys.openrouter) throw new Error("PROVIDER_NOT_CONFIGURED");
      const url = new URL("https://openrouter.ai/api/v1/generation");
      url.searchParams.set("id", generationId);
      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${keys.openrouter}` },
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) throw new Error("PROVIDER_RECEIPT_UNAVAILABLE");
      const { data } = (await response.json()) as {
        data?: Record<string, unknown>;
      };
      if (data?.id !== generationId)
        throw new Error("INVALID_PROVIDER_RECEIPT");
      return {
        ...providerUsage("openrouter", {
          prompt_tokens: data.native_tokens_prompt,
          completion_tokens: data.native_tokens_completion,
          cost: data.total_cost,
        }),
        status: "partial",
      };
    },
  );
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
      void this.providerJobs.tick().catch((error: unknown) => {
        this.logger.warn(
          `Provider job processing failed: ${error instanceof Error ? error.name : "Unknown"}`,
        );
      });
    }, 2000);
  }

  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    await this.auth.close();
    await this.wsTickets.close();
    await this.credentialCache.close();
    await this.providerJobs.close();
    await this.pool.end();
  }

  private envProviderKeys() {
    return envProviderKeys(this.cfg);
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
        if (effectiveMode === "byok") {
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
    kindFilter: AiModelKind | "all" = "llm",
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
    operation?: "text.generate" | "text.stream",
  ) {
    const accountId = this.resolveAccountId(authContext, headerAccountId);
    const catalog = await this.getCatalog(authContext.productId);
    return resolveChatTargetFromCatalog(
      catalog,
      accountId,
      requestedModel,
      headerFeatureId,
      operation,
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
    headers?: {
      byokMode?: ByokMode;
      byokApiKey?: string;
      allowPurchasedCredits?: boolean;
    },
  ) {
    const productId = authContext.productId;
    // In User JWT / PAT / WS-ticket modes, body accountId cannot override the
    // account bound to the verified credential.
    const accountId = authContext.accountId ?? input.accountId;
    const effectiveInput = { ...input, accountId };
    const catalog = await this.getCatalog(productId);

    const requestedByokMode = input.byokMode ?? headers?.byokMode;
    const requestedByokKey = headers?.byokApiKey;

    const options = {
      authContext,
      idempotencyKey: key,
      byokMode: requestedByokMode,
      byokApiKey: requestedByokKey,
      allowPurchasedCredits: headers?.allowPurchasedCredits,
    };
    const fingerprint = requestFingerprint({
      productId,
      input: effectiveInput,
    });
    const estimateHold = () => ({
      meters: {
        input_tokens: String(
          input.messages.reduce(
            (total, message) =>
              total + Math.ceil(Buffer.byteLength(message.content) / 3),
            0,
          ) +
            input.messages.length * 12,
        ),
        output_tokens: String(input.maxOutputTokens),
      },
    });
    if (
      requestedByokMode === "byok" ||
      requestedByokMode === "auto" ||
      requestedByokKey
    ) {
      const defaultModel = catalog.features.find(
        (feature) => feature.id === input.featureId,
      )?.defaultModelId;
      const model = catalog.models.find(
        (entry) => entry.id === (input.modelId ?? defaultModel),
      );
      if (!model) throw new BadRequestException({ code: "MODEL_NOT_FOUND" });
      const credentials = await this.resolveExecutionContext(
        authContext,
        accountId,
        model.provider,
        requestedByokMode,
        requestedByokKey,
      );
      if (credentials.mode === "byok") {
        return executeOperation(
          this,
          options,
          {
            accountId,
            featureId: input.featureId,
            modelId: model.id,
            provider: model.provider,
          },
          fingerprint,
          {
            estimateHold,
            execute: ({ credentials, captureUsage }) =>
              generate(
                model,
                input.messages,
                input.maxOutputTokens,
                credentials.keys,
                fetch,
                captureUsage,
                credentials.configs,
              ),
            mapError: mapLlmOperationError,
          },
          credentials,
        );
      }
    }

    const execution = await beginMeteredExecution(
      this,
      options,
      {
        accountId,
        featureId: input.featureId,
        ...(input.modelId ? { modelId: input.modelId } : {}),
      },
      fingerprint,
      estimateHold,
      "platform",
    );
    if (execution.state === "cached") return execution.response;
    if (execution.state !== "platform")
      throw new Error("Platform hold was not created");

    const { model } = execution;
    const platform = await this.credentialCache.getPlatformCredentials(
      productId,
      this.envProviderKeys(),
    );
    return runMeteredOperation(
      this,
      options,
      {
        accountId,
        featureId: input.featureId,
        modelId: model.id,
        provider: model.provider,
      },
      execution,
      {
        execute: ({ credentials, captureUsage }) =>
          generate(
            model,
            input.messages,
            input.maxOutputTokens,
            credentials.keys,
            fetch,
            captureUsage,
            credentials.configs,
          ),
        mapError: mapLlmOperationError,
      },
      { mode: "platform", ...platform },
    );
  }

  private chatRequestKey(auth: GatewayAuthContext, id: string): string {
    if (auth.mode !== "user_jwt" || !auth.accountId)
      throw new ForbiddenException({ code: "USER_TOKEN_REQUIRED" });
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
        id,
      )
    )
      throw new BadRequestException({ code: "INVALID_REQUEST_ID" });
    return `chat_${auth.productId}_${auth.accountId}_${id}`;
  }

  async cancelChatRequest(auth: GatewayAuthContext, id: string) {
    const key = this.chatRequestKey(auth, id);
    await this.pool.query(
      `INSERT INTO gateway.chat_requests (request_key, cancelled_at)
       VALUES ($1, now()) ON CONFLICT (request_key) DO UPDATE SET cancelled_at = now()
       WHERE chat_requests.cancelled_at IS NULL`,
      [key],
    );
    return { cancelled: true };
  }

  async chatRequestStatus(auth: GatewayAuthContext, id: string) {
    const key = this.chatRequestKey(auth, id);
    const result = await this.pool.query<{
      started_at: Date | null;
      cancelled_at: Date | null;
      finished_at: Date | null;
    }>(
      "SELECT started_at, cancelled_at, finished_at FROM gateway.chat_requests WHERE request_key = $1",
      [key],
    );
    const request = result.rows[0];
    if (!request) throw new NotFoundException({ code: "REQUEST_NOT_FOUND" });
    const cancelled = request.cancelled_at !== null;
    if (
      !request.finished_at &&
      request.started_at &&
      Date.now() - request.started_at.getTime() < 10 * 60_000
    )
      return { cancelled, state: "pending" } as const;
    const receipt = await this.billing.chatReceipt(
      auth.productId,
      auth.accountId!,
      key,
    );
    if (receipt.state === "released") {
      const reconciliation = await this.pool.query(
        "SELECT 1 FROM gateway.commit_outbox WHERE request_key = $1 AND state = 'pending' AND payload->>'action' IN ('reconcile_openrouter', 'commit')",
        [key],
      );
      if (reconciliation.rowCount)
        return { cancelled, state: "pending" } as const;
    }
    return { cancelled, ...receipt };
  }

  async trackChatRequest<Result>(
    auth: GatewayAuthContext,
    id: string,
    clientSignal: AbortSignal,
    execute: (
      key: string,
      signal: AbortSignal,
      beforeDispatch: () => Promise<void>,
    ) => Promise<Result>,
  ): Promise<Result> {
    const key = this.chatRequestKey(auth, id);
    const claimed = await this.pool.query(
      `INSERT INTO gateway.chat_requests (request_key, started_at)
       VALUES ($1, now()) ON CONFLICT DO NOTHING`,
      [key],
    );
    if (!claimed.rowCount)
      throw new ConflictException({ code: "REQUEST_ALREADY_REGISTERED" });
    const cancellation = new AbortController();
    const signal = AbortSignal.any([clientSignal, cancellation.signal]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let finished = false;
    const check = async () => {
      const result = await this.pool.query(
        "SELECT 1 FROM gateway.chat_requests WHERE request_key = $1 AND cancelled_at IS NOT NULL",
        [key],
      );
      if (result.rowCount) cancellation.abort();
    };
    const poll = () => {
      timer = setTimeout(() => {
        void check()
          .catch(() => undefined)
          .finally(() => {
            if (!finished && !signal.aborted) poll();
          });
      }, 500);
      timer.unref();
    };
    try {
      await check();
      if (signal.aborted)
        throw new HttpException(
          { code: clientDisconnected.code },
          clientDisconnected.status,
        );
      poll();
      return await execute(key, signal, async () => {
        await check();
        signal.throwIfAborted();
      });
    } finally {
      finished = true;
      clearTimeout(timer);
      await this.pool.query(
        "UPDATE gateway.chat_requests SET finished_at = now() WHERE request_key = $1",
        [key],
      );
    }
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
      allowPurchasedCredits?: boolean;
      signal?: AbortSignal;
      beforeDispatch?: () => Promise<void>;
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
    const maxOutputTokens =
      input.max_completion_tokens ?? input.max_tokens ?? undefined;
    const { system, messages, hasImages } = toModelMessages(input.messages);
    const tools = toAiTools(input.tools);
    const toolChoice = toAiToolChoice(input.tool_choice);
    const providerOptions = toProviderOptions(targetModel.provider, input);

    let upstreamStarted = false;
    return executeOperation(
      this,
      { ...headers, authContext, idempotencyKey: key },
      {
        accountId,
        featureId,
        modelId,
        provider: targetModel.provider,
      },
      requestFingerprint({ productId, accountId, featureId, modelId, input }),
      {
        estimateHold: () => ({
          meters: {
            input_tokens: String(estimateOpenAiInputTokens(input)),
            output_tokens: String(
              maxOutputTokens ?? DEFAULT_CHAT_MAX_OUTPUT_TOKENS,
            ),
          },
        }),
        async execute({ credentials, captureUsage, signal }) {
          const result = await executeLlm(
            targetModel,
            {
              system,
              messages,
              hasImages,
              temperature: input.temperature,
              maxOutputTokens,
              tools,
              toolChoice,
              providerOptions,
              responseFormat: input.response_format,
              abortSignal: signal,
            },
            credentials.keys,
            async (input, init) => {
              await headers.beforeDispatch?.();
              signal?.throwIfAborted();
              upstreamStarted = true;
              return fetch(input, init);
            },
            captureUsage,
            credentials.configs,
          );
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

          return { response: completion, usage: result.usage };
        },
        mapError: (error, byok) =>
          headers.signal?.aborted
            ? new UpstreamFailure(
                clientDisconnected,
                upstreamStarted && !(error instanceof ProviderRejected),
              )
            : mapLlmOperationError(error, byok),
      },
    );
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
      signal?: AbortSignal;
      beforeDispatch?: () => Promise<void>;
      allowPurchasedCredits?: boolean;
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
      "text.stream",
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

    if (reply.raw.destroyed || headers.signal?.aborted) return;
    const execution = await beginMeteredExecution(
      this,
      {
        authContext,
        idempotencyKey: key,
        allowPurchasedCredits: headers.allowPurchasedCredits,
      },
      { accountId, featureId, modelId },
      fingerprint,
      () => ({
        meters: {
          input_tokens: String(estimatedInput),
          output_tokens: String(reserveOutputTokens),
        },
      }),
      execCtx.mode,
      false,
    );
    const hold = execution.state === "platform" ? execution.hold : undefined;
    const model =
      execution.state === "platform" ? execution.model : targetModel;

    const { system, messages, hasImages } = toModelMessages(input.messages);
    const tools = toAiTools(input.tools);
    const toolChoice = toAiToolChoice(input.tool_choice);
    const providerOptions = toProviderOptions(model.provider, input);

    let clientClosed = false;
    const abortController = new AbortController();
    const onClose = () => {
      if (!reply.raw.writableEnded) {
        clientClosed = true;
        abortController.abort();
      }
    };
    const onCancel = () => {
      clientClosed = true;
      abortController.abort();
    };
    headers.signal?.addEventListener("abort", onCancel, { once: true });
    if (headers.signal?.aborted) onCancel();
    reply.raw.on("close", onClose);
    if (reply.raw.destroyed) onClose();
    const stopLease =
      hold &&
      startHoldLease(this, productId, key, hold.id, {
        intervalMs: 90_000,
        onError: (error) => abortController.abort(error),
      });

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
    let upstreamStarted = false;
    let generationId: string | undefined;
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
      abortController.signal.throwIfAborted();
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
          ...(model.provider === "openrouter" && hold
            ? {
                onProviderId: (id: string) => {
                  if (/^gen-[a-zA-Z0-9_-]{1,200}$/.test(id)) generationId = id;
                },
              }
            : {}),
        },
        execCtx.keys,
        async (input, init) => {
          await headers.beforeDispatch?.();
          abortController.signal.throwIfAborted();
          upstreamStarted = true;
          return fetch(input, init);
        },
        async (usage) => {
          capturedUsage = usage;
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
        await settleMeteredExecution(
          this,
          { authContext, idempotencyKey: key, signal: headers.signal },
          { accountId, featureId, modelId },
          hold?.id,
          finalUsage,
          { streamed: true },
        );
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
      const failure = clientClosed
        ? clientDisconnected
        : { code: "PROVIDER_FAILED" };
      if (clientClosed && !upstreamStarted) {
        await settleMeteredExecution(
          this,
          { authContext, idempotencyKey: key },
          { accountId, featureId, modelId },
          hold?.id,
          undefined,
          { error: failure },
        );
        return;
      }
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
        if (clientClosed) return;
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
            { error: failure },
          );
        } else if (error instanceof ProviderRejected) {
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
            { error: failure },
          );
        } else if (generationId) {
          await this.outbox.enqueue(
            key,
            {
              action: "reconcile_openrouter",
              holdId: hold.id,
              generationId,
              deadline: Date.now() + 15 * 60_000,
            },
            { error: failure },
          );
        } else if (clientClosed) {
          await this.outbox.enqueue(
            key,
            {
              holdId: hold.id,
              action: "report_discrepancy",
              reason: "client_disconnected",
            },
            { error: failure },
          );
        } else {
          await this.billing
            .reportDiscrepancy(productId, hold.id, "provider_outcome_unknown")
            .catch(() => undefined);
        }
        if (clientClosed) return;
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
      stopLease?.();
      reply.raw.off("close", onClose);
      headers.signal?.removeEventListener("abort", onCancel);
      if (!isByok) {
        this.triggerFlush();
      }
      if (streamStarted && !reply.raw.destroyed && !reply.raw.writableEnded) {
        reply.raw.end();
      }
    }
  }
}
