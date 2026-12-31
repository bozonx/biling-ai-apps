import {
  BadRequestException,
  ConflictException,
  HttpException,
  UnauthorizedException,
} from "@nestjs/common";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { createHash, randomUUID } from "node:crypto";
import WebSocket, { type WebSocketServer } from "ws";
import { BillingHttpError } from "@billing/client";
import { byokModeSchema, type ByokMode } from "@billing/contracts";
import type { GatewayAuthContext } from "./auth.js";
import type { GatewayService } from "./module.js";
import type { MeteredUsagePayload } from "./provider-usage.js";
import { writeWsHttpError } from "./stt-deepgram.js";

export const DEFAULT_GEMINI_LIVE_UPSTREAM_URL =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContent";

export const GEMINI_AUDIO_TOKENS_PER_SECOND = 32;
const INITIAL_HOLD_AUDIO_INPUT_TOKENS = "3840";
const INITIAL_HOLD_OUTPUT_TOKENS = "512";
const SETUP_TIMEOUT_MS = 15_000;
const HEARTBEAT_INTERVAL_MS = 90_000;
const EXTEND_HOLD_SECONDS = 300;
const MAX_PENDING_CLIENT_MESSAGES = 64;

function hashValue(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function headerValue(
  headers: IncomingMessage["headers"],
  name: string,
): string | undefined {
  const raw = headers[name.toLowerCase()];
  if (Array.isArray(raw)) return raw[0];
  return typeof raw === "string" ? raw : undefined;
}

function extractBearer(auth: string | undefined): string {
  if (!auth?.startsWith("Bearer ")) {
    throw new UnauthorizedException({ code: "INVALID_API_KEY" });
  }
  const token = auth.slice(7).trim();
  if (!token) {
    throw new UnauthorizedException({ code: "INVALID_API_KEY" });
  }
  return token;
}

export function extractGoogleLiveApiKey(
  headers: IncomingMessage["headers"],
): string {
  const auth = headerValue(headers, "authorization");
  if (auth !== undefined) {
    return extractBearer(auth);
  }
  const googKey = headerValue(headers, "x-goog-api-key")?.trim();
  if (googKey) return googKey;
  throw new UnauthorizedException({ code: "INVALID_API_KEY" });
}

function rawDataToUtf8(data: WebSocket.RawData): string {
  if (typeof data === "string") return data;
  if (Buffer.isBuffer(data)) return data.toString("utf8");
  if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
  return Buffer.from(data).toString("utf8");
}

function parseByokModeHeader(raw: string | undefined): ByokMode | undefined {
  if (raw === undefined || raw.trim() === "") return undefined;
  const parsed = byokModeSchema.safeParse(raw.trim().toLowerCase());
  if (!parsed.success) {
    throw new BadRequestException({ code: "INVALID_BYOK_MODE" });
  }
  return parsed.data;
}

function toHttpErrorInfo(error: unknown): { status: number; code: string } {
  if (error instanceof HttpException) {
    const status = error.getStatus();
    const res = error.getResponse();
    const code =
      typeof res === "object" && res !== null && "code" in res
        ? String((res as { code: unknown }).code)
        : "BILLING_REJECTED";
    return { status, code };
  }
  return { status: 503, code: "PROVIDER_FAILED" };
}

function parseSampleRateFromMime(mimeType: string | undefined): number {
  if (!mimeType) return 16000;
  const match = /rate=(\d+)/i.exec(mimeType);
  if (!match) return 16000;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 16000;
}

function base64ByteLength(base64: string): number {
  const cleaned = base64.replace(/\s+/g, "");
  if (!cleaned.length) return 0;
  const padding = cleaned.endsWith("==") ? 2 : cleaned.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((cleaned.length * 3) / 4) - padding);
}

interface GeminiModalityDetail {
  modality?: unknown;
  tokenCount?: unknown;
}

interface GeminiUsageMetadata {
  promptTokenCount?: unknown;
  responseTokenCount?: unknown;
  candidatesTokenCount?: unknown;
  cachedContentTokenCount?: unknown;
  thoughtsTokenCount?: unknown;
  totalTokenCount?: unknown;
  promptTokensDetails?: unknown;
}

interface UsageCounters {
  promptTokenCount: number;
  audioInputTokens: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  totalTokenCount: number;
}

function nonNegativeInt(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : 0;
}

export class GeminiLiveUsageTracker {
  private audioMs = 0;
  private hasUsageMetadata = false;
  private lastSnapshot: UsageCounters | undefined;
  private accumulated: UsageCounters = {
    promptTokenCount: 0,
    audioInputTokens: 0,
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    totalTokenCount: 0,
  };
  private latestRawUsage: Record<string, unknown> | undefined;

  recordClientMessage(raw: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== "object") return;
    const realtimeInput = (parsed as { realtimeInput?: unknown }).realtimeInput;
    if (!realtimeInput || typeof realtimeInput !== "object") return;
    const ri = realtimeInput as {
      audio?: { mimeType?: unknown; data?: unknown };
      mediaChunks?: Array<{ mimeType?: unknown; data?: unknown }>;
    };

    const recordChunk = (chunk: { mimeType?: unknown; data?: unknown }) => {
      if (typeof chunk.data !== "string" || !chunk.data.length) return;
      const mimeType =
        typeof chunk.mimeType === "string" ? chunk.mimeType : undefined;
      if (mimeType && !mimeType.toLowerCase().includes("audio")) return;
      const rate = parseSampleRateFromMime(mimeType);
      const bytes = base64ByteLength(chunk.data);
      const bytesPerMs = (rate * 2) / 1000;
      if (bytesPerMs > 0) {
        this.audioMs += bytes / bytesPerMs;
      }
    };

    if (ri.audio && typeof ri.audio === "object") {
      recordChunk(ri.audio);
    }
    if (Array.isArray(ri.mediaChunks)) {
      for (const chunk of ri.mediaChunks) {
        if (chunk && typeof chunk === "object") recordChunk(chunk);
      }
    }
  }

  recordServerMessage(raw: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== "object") return;
    const usage = (parsed as { usageMetadata?: unknown }).usageMetadata;
    if (!usage || typeof usage !== "object") return;
    const meta = usage as GeminiUsageMetadata;

    const promptTokenCount = nonNegativeInt(meta.promptTokenCount);
    const cachedInputTokens = nonNegativeInt(meta.cachedContentTokenCount);
    const outputTokens =
      nonNegativeInt(meta.responseTokenCount) ||
      nonNegativeInt(meta.candidatesTokenCount);
    const reasoningTokens = nonNegativeInt(meta.thoughtsTokenCount);
    const totalTokenCount =
      nonNegativeInt(meta.totalTokenCount) ||
      promptTokenCount + outputTokens + reasoningTokens;

    let audioInputTokens = 0;
    if (Array.isArray(meta.promptTokensDetails)) {
      for (const detail of meta.promptTokensDetails) {
        if (!detail || typeof detail !== "object") continue;
        const d = detail as GeminiModalityDetail;
        if (
          typeof d.modality === "string" &&
          d.modality.toUpperCase() === "AUDIO"
        ) {
          audioInputTokens += nonNegativeInt(d.tokenCount);
        }
      }
    }
    const inputTokens = Math.max(
      0,
      promptTokenCount - audioInputTokens - cachedInputTokens,
    );

    const current: UsageCounters = {
      promptTokenCount,
      audioInputTokens,
      inputTokens,
      cachedInputTokens,
      outputTokens,
      reasoningTokens,
      totalTokenCount,
    };

    if (totalTokenCount === 0) return;
    this.hasUsageMetadata = true;
    this.latestRawUsage = meta as Record<string, unknown>;

    if (!this.lastSnapshot) {
      this.accumulated = { ...current };
      this.lastSnapshot = current;
      return;
    }

    const isPromptCumulative =
      current.promptTokenCount >= this.lastSnapshot.promptTokenCount &&
      current.audioInputTokens >= this.lastSnapshot.audioInputTokens;
    const isOutputCumulative =
      isPromptCumulative &&
      current.outputTokens >= this.lastSnapshot.outputTokens &&
      current.reasoningTokens >= this.lastSnapshot.reasoningTokens;

    if (isPromptCumulative) {
      // Cumulative prompt update: add delta relative to previous high-water mark
      // Clamp component deltas so total accounted prompt tokens never exceed deltaPrompt
      // even when previously uncached input tokens shift into cachedContentTokenCount.
      const deltaPrompt = Math.max(
        0,
        current.promptTokenCount - this.lastSnapshot.promptTokenCount,
      );
      const rawDeltaAudio = Math.max(
        0,
        current.audioInputTokens - this.lastSnapshot.audioInputTokens,
      );
      const deltaAudio = Math.min(rawDeltaAudio, deltaPrompt);
      const rawDeltaCached = Math.max(
        0,
        current.cachedInputTokens - this.lastSnapshot.cachedInputTokens,
      );
      const deltaCached = Math.min(rawDeltaCached, deltaPrompt - deltaAudio);
      const deltaInput = Math.max(0, deltaPrompt - deltaAudio - deltaCached);
      this.accumulated.promptTokenCount += deltaPrompt;
      this.accumulated.audioInputTokens += deltaAudio;
      this.accumulated.cachedInputTokens += deltaCached;
      this.accumulated.inputTokens += deltaInput;
    } else {
      // Per-turn prompt reset: add full current snapshot
      this.accumulated.promptTokenCount += current.promptTokenCount;
      this.accumulated.audioInputTokens += current.audioInputTokens;
      this.accumulated.inputTokens += current.inputTokens;
      this.accumulated.cachedInputTokens += current.cachedInputTokens;
    }

    if (isOutputCumulative) {
      // Cumulative output update: add delta relative to previous high-water mark
      this.accumulated.outputTokens += Math.max(
        0,
        current.outputTokens - this.lastSnapshot.outputTokens,
      );
      this.accumulated.reasoningTokens += Math.max(
        0,
        current.reasoningTokens - this.lastSnapshot.reasoningTokens,
      );
    } else {
      // Per-turn output reset: add full current snapshot
      this.accumulated.outputTokens += current.outputTokens;
      this.accumulated.reasoningTokens += current.reasoningTokens;
    }

    this.accumulated.totalTokenCount =
      this.accumulated.promptTokenCount +
      this.accumulated.outputTokens +
      this.accumulated.reasoningTokens;
    this.lastSnapshot = current;
  }

  toExtendMeters(
    bufferAudioTokens: number,
    bufferOutputTokens: number,
  ): Record<string, string> {
    const currentAudio = this.hasUsageMetadata
      ? this.accumulated.audioInputTokens
      : Math.ceil((this.audioMs / 1000) * GEMINI_AUDIO_TOKENS_PER_SECOND);
    return {
      audio_input_tokens: String(currentAudio + bufferAudioTokens),
      output_tokens: String(this.accumulated.outputTokens + bufferOutputTokens),
      ...(this.accumulated.inputTokens > 0
        ? { input_tokens: String(this.accumulated.inputTokens) }
        : {}),
      ...(this.accumulated.cachedInputTokens > 0
        ? { cached_input_tokens: String(this.accumulated.cachedInputTokens) }
        : {}),
      ...(this.accumulated.reasoningTokens > 0
        ? { reasoning_tokens: String(this.accumulated.reasoningTokens) }
        : {}),
    };
  }

  toMeteredUsage(status: "ok" | "partial" | "error"): MeteredUsagePayload {
    const hasPositiveTokens =
      this.accumulated.audioInputTokens > 0 ||
      this.accumulated.inputTokens > 0 ||
      this.accumulated.cachedInputTokens > 0 ||
      this.accumulated.outputTokens > 0 ||
      this.accumulated.reasoningTokens > 0;

    if (this.hasUsageMetadata && hasPositiveTokens) {
      const meters: Record<string, string> = {};
      if (this.accumulated.audioInputTokens > 0) {
        meters.audio_input_tokens = String(this.accumulated.audioInputTokens);
      }
      if (this.accumulated.inputTokens > 0) {
        meters.input_tokens = String(this.accumulated.inputTokens);
      }
      if (this.accumulated.cachedInputTokens > 0) {
        meters.cached_input_tokens = String(this.accumulated.cachedInputTokens);
      }
      if (this.accumulated.outputTokens > 0) {
        meters.output_tokens = String(this.accumulated.outputTokens);
      }
      if (this.accumulated.reasoningTokens > 0) {
        meters.reasoning_tokens = String(this.accumulated.reasoningTokens);
      }
      return {
        meters,
        rawUsage: this.latestRawUsage,
        status,
      };
    }

    if (this.audioMs > 0) {
      const estimatedAudioTokens = Math.ceil(
        (this.audioMs / 1000) * GEMINI_AUDIO_TOKENS_PER_SECOND,
      );
      return {
        meters: { audio_input_tokens: String(estimatedAudioTokens) },
        rawUsage: {
          fallback: "audio_duration",
          audioMs: Math.round(this.audioMs),
        },
        status,
      };
    }

    return { meters: {}, status };
  }
}

export async function handleGeminiLiveUpgrade(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  service: GatewayService,
  wss: WebSocketServer,
  options?: { upstreamUrl?: string; heartbeatIntervalMs?: number },
): Promise<void> {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (
    url.searchParams.has("token") ||
    url.searchParams.has("jwt") ||
    url.searchParams.has("access_token")
  ) {
    writeWsHttpError(socket, 401, "TOKEN_IN_QUERY_FORBIDDEN");
    return;
  }

  let authContext: GatewayAuthContext;
  let accountId: string;
  let headerFeatureId: string | undefined;
  let byokMode: ByokMode | undefined;
  let byokApiKey: string | undefined;

  try {
    const ticket = url.searchParams.get("ticket")?.trim();
    if (ticket) {
      authContext = await service.wsTickets.consume(ticket, "live");
    } else {
      const token = extractGoogleLiveApiKey(req.headers);
      authContext = await service.auth.authenticate(token);
    }
    accountId = service.resolveAccountId(
      authContext,
      headerValue(req.headers, "x-billing-account-id"),
    );
    headerFeatureId = headerValue(req.headers, "x-billing-feature-id");
    byokMode = parseByokModeHeader(
      headerValue(req.headers, "x-billing-byok-mode"),
    );
    byokApiKey = headerValue(req.headers, "x-byok-api-key");
  } catch (error) {
    const info = toHttpErrorInfo(error);
    writeWsHttpError(socket, info.status, info.code);
    return;
  }

  const explicitKey = headerValue(req.headers, "idempotency-key");
  const requestKey = explicitKey ?? `gl_${randomUUID().replace(/-/g, "")}`;
  const preRequestedModel =
    url.searchParams.get("model")?.trim() ||
    headerValue(req.headers, "x-billing-model")?.trim() ||
    undefined;

  let featureId: string | undefined;
  let targetModel: { id: string; provider: string; model: string } | undefined;
  let execCtx:
    Awaited<ReturnType<GatewayService["resolveExecutionContext"]>> | undefined;
  let hold: { id: string } | undefined;
  let isByok = false;

  const prepareBilling = async (requestedModel: string) => {
    const resolved = await service.resolveSttTarget(
      authContext,
      "google",
      requestedModel,
      accountId,
      headerFeatureId,
      { allowLlmFallback: true },
    );
    featureId = resolved.featureId;
    targetModel = resolved.model;
    execCtx = await service.resolveExecutionContext(
      authContext,
      accountId,
      "google",
      byokMode,
      byokApiKey,
    );
    isByok = execCtx.mode === "byok";
    if (isByok) {
      await service.billing
        .authorizeByok(authContext.productId, {
          accountId,
          featureId,
          modelId: targetModel.id,
          ...(authContext.actorId ? { actorId: authContext.actorId } : {}),
        })
        .catch((error) => service.rethrowBilling(error));
    } else {
      const fingerprint = hashValue(
        JSON.stringify({
          productId: authContext.productId,
          accountId,
          featureId,
          modelId: targetModel.id,
        }),
      );
      if (explicitKey) {
        const existing = await service.outbox.findExisting(requestKey);
        if (existing) {
          if (existing.fingerprint !== fingerprint) {
            throw new ConflictException({ code: "IDEMPOTENCY_CONFLICT" });
          }
          throw new ConflictException({ code: "REQUEST_IN_PROGRESS" });
        }
      }
      const reserved = await service.billing
        .reserveMetered(
          authContext.productId,
          {
            accountId,
            featureId,
            modelId: targetModel.id,
            ...(authContext.actorId ? { actorId: authContext.actorId } : {}),
            meters: {
              audio_input_tokens: INITIAL_HOLD_AUDIO_INPUT_TOKENS,
              output_tokens: INITIAL_HOLD_OUTPUT_TOKENS,
            },
          },
          requestKey,
        )
        .catch((error) => service.rethrowBilling(error));
      hold = reserved.hold;
      const prior = await service.outbox.begin(
        requestKey,
        fingerprint,
        hold.id,
        authContext.productId,
      );
      if (!prior.created) {
        throw new ConflictException({ code: "REQUEST_IN_PROGRESS" });
      }
    }
  };

  if (preRequestedModel) {
    try {
      await prepareBilling(preRequestedModel);
    } catch (error) {
      const info = toHttpErrorInfo(error);
      writeWsHttpError(socket, info.status, info.code);
      return;
    }
  }

  wss.handleUpgrade(req, socket, head, (ws) => {
    const tracker = new GeminiLiveUsageTracker();
    let upstream: WebSocket | undefined;
    let setupDone = false;
    let settled = false;
    let clientClosed = false;
    let billingInFlight = false;
    let upstreamOpened = false;
    let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
    const heartbeatMs = options?.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS;
    const pendingClientMessages: Array<{
      data: WebSocket.RawData;
      isBinary: boolean;
    }> = [];

    const setupTimer = setTimeout(() => {
      if (setupDone) return;
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            error: { code: 408, message: "SETUP_TIMEOUT" },
          }),
        );
        ws.close(4408, "SETUP_TIMEOUT");
      }
      void finalizeUsage("error");
    }, SETUP_TIMEOUT_MS);

    const finalizeUsage = async (status: "ok" | "partial" | "error") => {
      if (billingInFlight || settled) return;
      settled = true;
      clearTimeout(setupTimer);
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = undefined;
      }
      if (!targetModel || !featureId) return;
      const usage = tracker.toMeteredUsage(status);
      const hasMeters = Object.keys(usage.meters).length > 0;
      if (isByok) {
        if (!hasMeters && status === "ok") return;
        await service.recordByokUsageDurable(authContext, requestKey, {
          accountId,
          featureId,
          modelId: targetModel.id,
          meters: usage.meters,
          ...(usage.rawUsage ? { rawUsage: usage.rawUsage } : {}),
          status: usage.status,
        });
      } else if (hold) {
        if (!hasMeters) {
          await service.outbox.enqueue(
            requestKey,
            {
              holdId: hold.id,
              action: "release",
            },
            { done: true },
          );
        } else {
          await service.outbox.enqueue(
            requestKey,
            {
              holdId: hold.id,
              action: "commit",
              usage,
            },
            { done: true },
          );
        }
        void service.outbox.flush().catch(() => undefined);
      }
    };

    const connectUpstream = async (firstSetupRaw: string) => {
      let setupObj: Record<string, unknown>;
      try {
        setupObj = JSON.parse(firstSetupRaw) as Record<string, unknown>;
      } catch {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(
            JSON.stringify({ error: { code: 400, message: "INVALID_SETUP" } }),
          );
          ws.close(4400, "INVALID_SETUP");
        }
        await finalizeUsage("error");
        return;
      }

      const setupSection =
        setupObj.setup && typeof setupObj.setup === "object"
          ? (setupObj.setup as Record<string, unknown>)
          : undefined;

      if (!targetModel || !execCtx) {
        const setupModel =
          typeof setupSection?.model === "string"
            ? setupSection.model.replace(/^models\//, "").trim()
            : "";
        if (!setupModel) {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(
              JSON.stringify({
                error: { code: 400, message: "MODEL_REQUIRED" },
              }),
            );
            ws.close(4400, "MODEL_REQUIRED");
          }
          await finalizeUsage("error");
          return;
        }
        billingInFlight = true;
        try {
          await prepareBilling(setupModel);
        } catch (error) {
          billingInFlight = false;
          const info = toHttpErrorInfo(error);
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(
              JSON.stringify({
                error: { code: info.status, message: info.code },
              }),
            );
            ws.close(4000 + info.status, info.code);
          }
          return;
        } finally {
          billingInFlight = false;
        }
      }

      if (clientClosed || settled || ws.readyState !== WebSocket.OPEN) {
        await finalizeUsage("error");
        return;
      }

      if (setupSection && targetModel) {
        setupSection.model = `models/${targetModel.model}`;
      }
      const normalizedSetup = JSON.stringify(setupObj);
      const rawConfigBaseUrl = execCtx!.configs.google?.baseUrl?.trim();
      const normalizedConfigBaseUrl = rawConfigBaseUrl
        ? rawConfigBaseUrl
            .replace(/^https:\/\//i, "wss://")
            .replace(/^http:\/\//i, "ws://")
        : undefined;
      const upstreamUrl =
        options?.upstreamUrl ??
        normalizedConfigBaseUrl ??
        DEFAULT_GEMINI_LIVE_UPSTREAM_URL;

      upstream = new WebSocket(upstreamUrl, {
        headers: {
          "x-goog-api-key": execCtx!.keys.google ?? "",
        },
      });

      upstream.on("open", () => {
        upstreamOpened = true;
        if (clientClosed || settled || ws.readyState !== WebSocket.OPEN) {
          upstream?.close();
          void finalizeUsage("ok");
          return;
        }
        if (!isByok && hold) {
          heartbeatTimer = setInterval(() => {
            void service.outbox.heartbeat(requestKey).catch(() => undefined);
            void service.billing
              .extendHold(
                authContext.productId,
                hold!.id,
                EXTEND_HOLD_SECONDS,
                tracker.toExtendMeters(
                  Number(INITIAL_HOLD_AUDIO_INPUT_TOKENS),
                  Number(INITIAL_HOLD_OUTPUT_TOKENS),
                ),
              )
              .catch((error: unknown) => {
                const status =
                  error instanceof BillingHttpError
                    ? error.status
                    : error instanceof HttpException
                      ? error.getStatus()
                      : undefined;
                if (
                  status === 401 ||
                  status === 402 ||
                  status === 403 ||
                  status === 404 ||
                  status === 409 ||
                  status === 429
                ) {
                  const code =
                    error instanceof BillingHttpError
                      ? (error.code ?? "BILLING_REJECTED")
                      : error instanceof HttpException
                        ? toHttpErrorInfo(error).code
                        : "BILLING_REJECTED";
                  if (ws.readyState === WebSocket.OPEN) {
                    ws.send(
                      JSON.stringify({
                        error: { code: status, message: code },
                      }),
                    );
                    ws.close(4000 + status, code);
                  }
                  if (
                    upstream &&
                    (upstream.readyState === WebSocket.OPEN ||
                      upstream.readyState === WebSocket.CONNECTING)
                  ) {
                    upstream.close();
                  }
                  void finalizeUsage("partial");
                }
              });
          }, heartbeatMs);
        }
        upstream!.send(normalizedSetup);
        while (pendingClientMessages.length > 0) {
          const queued = pendingClientMessages.shift()!;
          if (upstream!.readyState === WebSocket.OPEN) {
            if (!queued.isBinary) {
              tracker.recordClientMessage(rawDataToUtf8(queued.data));
            }
            upstream!.send(queued.data, { binary: queued.isBinary });
          }
        }
      });

      upstream.on("message", (data, isBinary) => {
        tracker.recordServerMessage(rawDataToUtf8(data));
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(data, { binary: isBinary });
        }
      });

      upstream.on("unexpected-response", (_req, res) => {
        const status =
          res.statusCode && res.statusCode >= 400 && res.statusCode < 600
            ? res.statusCode
            : 503;
        const code =
          isByok && (status === 401 || status === 403)
            ? "BYOK_PROVIDER_AUTH_FAILED"
            : isByok && status === 429
              ? "BYOK_PROVIDER_QUOTA_EXCEEDED"
              : "PROVIDER_FAILED";
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ error: { code: status, message: code } }));
          ws.close(4000 + status, code);
        }
        void finalizeUsage("error");
      });

      upstream.on("error", () => {
        if (!upstreamOpened && ws.readyState === WebSocket.OPEN) {
          ws.send(
            JSON.stringify({
              error: { code: 503, message: "PROVIDER_FAILED" },
            }),
          );
          ws.close(4503, "PROVIDER_FAILED");
        } else if (ws.readyState === WebSocket.OPEN) {
          ws.close(1011, "Upstream error");
        }
        void finalizeUsage(upstreamOpened ? "partial" : "error");
      });

      upstream.on("close", (code, reason) => {
        if (ws.readyState === WebSocket.OPEN) {
          const safeCode =
            code >= 1000 && code <= 4999 && code !== 1005 && code !== 1006
              ? code
              : 1000;
          ws.close(safeCode, reason.toString());
        }
        void finalizeUsage("ok");
      });
    };

    ws.on("message", (data, isBinary) => {
      if (!isBinary) {
        const text = data.toString();
        if (!setupDone) {
          setupDone = true;
          clearTimeout(setupTimer);
          void connectUpstream(text);
          return;
        }
      }
      if (!upstream || upstream.readyState === WebSocket.CONNECTING) {
        if (pendingClientMessages.length >= MAX_PENDING_CLIENT_MESSAGES) {
          pendingClientMessages.shift();
        }
        pendingClientMessages.push({ data, isBinary });
        return;
      }
      if (upstream.readyState === WebSocket.OPEN) {
        if (!isBinary) {
          tracker.recordClientMessage(data.toString());
        }
        upstream.send(data, { binary: isBinary });
      }
    });

    ws.on("close", () => {
      clientClosed = true;
      if (
        upstream &&
        (upstream.readyState === WebSocket.OPEN ||
          upstream.readyState === WebSocket.CONNECTING)
      ) {
        upstream.close();
      }
      void finalizeUsage("ok");
    });

    ws.on("error", () => {
      clientClosed = true;
      if (
        upstream &&
        (upstream.readyState === WebSocket.OPEN ||
          upstream.readyState === WebSocket.CONNECTING)
      ) {
        upstream.close();
      }
      void finalizeUsage("error");
    });
  });
}
