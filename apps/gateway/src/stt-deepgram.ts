import {
  BadRequestException,
  ConflictException,
  HttpException,
  ServiceUnavailableException,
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

const DEFAULT_DEEPGRAM_HTTP_BASE_URL = "https://api.deepgram.com";
const DEFAULT_DEEPGRAM_WS_BASE_URL = "wss://api.deepgram.com";
const INITIAL_HOLD_AUDIO_SECONDS = "120";
const HEARTBEAT_INTERVAL_MS = 90_000;
const EXTEND_HOLD_SECONDS = 300;

const ALLOWED_DEEPGRAM_QUERY_PARAMS = new Set([
  "language",
  "detect_language",
  "punctuate",
  "smart_format",
  "encoding",
  "sample_rate",
  "channels",
  "interim_results",
  "endpointing",
  "diarize",
  "keyterm",
  "utterances",
  "multichannel",
  "numerals",
  "profanity_filter",
  "redact",
  "vad_events",
  "mip_opt_out",
]);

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

export function extractDeepgramApiKey(auth: string | undefined): string {
  const match = /^(?:Bearer|Token)\s+(.+)$/i.exec(auth?.trim() ?? "");
  const token = match?.[1]?.trim();
  if (!token) {
    throw new UnauthorizedException({ code: "INVALID_API_KEY" });
  }
  return token;
}

function parseByokModeHeader(raw: string | undefined): ByokMode | undefined {
  if (raw === undefined || raw.trim() === "") return undefined;
  const parsed = byokModeSchema.safeParse(raw.trim().toLowerCase());
  if (!parsed.success) {
    throw new BadRequestException({ code: "INVALID_BYOK_MODE" });
  }
  return parsed.data;
}

function statusTextFor(status: number): string {
  switch (status) {
    case 400:
      return "Bad Request";
    case 401:
      return "Unauthorized";
    case 402:
      return "Payment Required";
    case 403:
      return "Forbidden";
    case 404:
      return "Not Found";
    case 409:
      return "Conflict";
    case 429:
      return "Too Many Requests";
    case 502:
      return "Bad Gateway";
    case 503:
      return "Service Unavailable";
    default:
      return "Error";
  }
}

export function writeWsHttpError(
  socket: Duplex,
  status: number,
  code: string,
): void {
  if (socket.destroyed) return;
  const body = JSON.stringify({ code });
  const response =
    `HTTP/1.1 ${status} ${statusTextFor(status)}\r\n` +
    `Content-Type: application/json\r\n` +
    `Content-Length: ${Buffer.byteLength(body)}\r\n` +
    `Connection: close\r\n\r\n` +
    body;
  socket.write(response);
  socket.destroy();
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

export function buildDeepgramUpstreamUrl(
  protocol: "ws" | "http",
  searchParams: URLSearchParams,
  resolvedModel: string,
  baseUrl?: string,
): string {
  const defaultBase =
    protocol === "ws"
      ? DEFAULT_DEEPGRAM_WS_BASE_URL
      : DEFAULT_DEEPGRAM_HTTP_BASE_URL;
  let base = (baseUrl?.trim() || defaultBase).replace(/\/$/, "");
  if (protocol === "ws") {
    base = base
      .replace(/^https:\/\//i, "wss://")
      .replace(/^http:\/\//i, "ws://");
  } else {
    base = base
      .replace(/^wss:\/\//i, "https://")
      .replace(/^ws:\/\//i, "http://");
  }
  const forwarded = new URLSearchParams();
  forwarded.set("model", resolvedModel);
  for (const [key, value] of searchParams.entries()) {
    if (ALLOWED_DEEPGRAM_QUERY_PARAMS.has(key)) {
      forwarded.append(key, value);
    }
  }
  return `${base}/v1/listen?${forwarded.toString()}`;
}

export function estimatePcmDurationSeconds(
  bytes: number,
  sampleRate: number,
  channels: number,
  encoding?: string,
): number {
  if (!Number.isFinite(bytes) || bytes <= 0) return 0;
  const safeRate =
    Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 16000;
  const safeChannels = Number.isFinite(channels) && channels > 0 ? channels : 1;
  const enc = (encoding ?? "linear16").toLowerCase();
  if (enc === "opus") {
    // Compressed stream: approximate at ~48 kbps (6000 bytes/sec)
    return Math.ceil(bytes / 6000);
  }
  const bytesPerSample = enc === "mulaw" || enc === "alaw" ? 1 : 2;
  const bytesPerSecond = safeRate * safeChannels * bytesPerSample;
  return Math.ceil(bytes / bytesPerSecond);
}

export function parseDeepgramMetadata(
  raw: string,
): { duration?: number; requestId?: string } | null {
  try {
    const parsed = JSON.parse(raw) as {
      type?: unknown;
      duration?: unknown;
      request_id?: unknown;
    };
    if (parsed.type !== "Metadata") return null;
    const duration =
      typeof parsed.duration === "number" &&
      Number.isFinite(parsed.duration) &&
      parsed.duration >= 0
        ? parsed.duration
        : undefined;
    const requestId =
      typeof parsed.request_id === "string" ? parsed.request_id : undefined;
    return { duration, requestId };
  } catch {
    return null;
  }
}

export async function handleDeepgramBatchHttp(
  service: GatewayService,
  options: {
    authContext: GatewayAuthContext;
    idempotencyKey: string;
    query: Record<string, string | string[] | undefined>;
    contentType?: string;
    body: unknown;
    accountId?: string;
    featureId?: string;
    byokMode?: ByokMode;
    byokApiKey?: string;
    fetchImpl?: typeof fetch;
  },
): Promise<unknown> {
  const { authContext } = options;
  const searchParams = new URLSearchParams();
  for (const [k, v] of Object.entries(options.query)) {
    if (Array.isArray(v)) {
      for (const item of v) {
        if (typeof item === "string") searchParams.append(k, item);
      }
    } else if (typeof v === "string") {
      searchParams.append(k, v);
    }
  }
  const requestedModel = searchParams.get("model")?.trim() || undefined;
  const {
    accountId,
    featureId,
    model: targetModel,
  } = await service.resolveSttTarget(
    authContext,
    "deepgram",
    requestedModel,
    options.accountId,
    options.featureId,
    { preferredFeatureKey: "stt.transcribe" },
  );
  const execCtx = await service.resolveExecutionContext(
    authContext,
    accountId,
    "deepgram",
    options.byokMode,
    options.byokApiKey,
  );
  const isByok = execCtx.mode === "byok";
  const key = options.idempotencyKey;

  const isJsonBody =
    typeof options.contentType === "string" &&
    options.contentType.toLowerCase().includes("application/json");
  let requestBody: BodyInit;
  let contentTypeHeader: string;
  if (Buffer.isBuffer(options.body)) {
    requestBody = new Uint8Array(options.body);
    contentTypeHeader = options.contentType || "application/octet-stream";
  } else if (isJsonBody || (options.body && typeof options.body === "object")) {
    const urlObj = zUrlBody(options.body);
    requestBody = JSON.stringify({ url: urlObj.url });
    contentTypeHeader = "application/json";
  } else {
    throw new BadRequestException({ code: "INVALID_REQUEST" });
  }

  let hold: { id: string } | undefined;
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
        query: searchParams.toString(),
        bodyType: Buffer.isBuffer(options.body) ? options.body.length : "json",
      }),
    );
    const existing = await service.outbox.findExisting(key);
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        throw new ConflictException({ code: "IDEMPOTENCY_CONFLICT" });
      }
      if (existing.response) {
        if ((existing.response as { error?: unknown }).error) {
          throw new ServiceUnavailableException({ code: "PROVIDER_FAILED" });
        }
        return existing.response;
      }
      throw new ConflictException({ code: "REQUEST_IN_PROGRESS" });
    }
    const reserved = await service.billing
      .reserveMetered(
        authContext.productId,
        {
          accountId,
          featureId,
          modelId: targetModel.id,
          ...(authContext.actorId ? { actorId: authContext.actorId } : {}),
          meters: { audio_seconds: INITIAL_HOLD_AUDIO_SECONDS },
        },
        key,
      )
      .catch((error) => service.rethrowBilling(error));
    hold = reserved.hold;
    const prior = await service.outbox.begin(
      key,
      fingerprint,
      hold.id,
      authContext.productId,
    );
    if (!prior.created) {
      throw new ConflictException({ code: "REQUEST_IN_PROGRESS" });
    }
  }

  const upstreamUrl = buildDeepgramUpstreamUrl(
    "http",
    searchParams,
    targetModel.model,
    execCtx.configs.deepgram?.baseUrl,
  );
  const fetchFn = options.fetchImpl ?? fetch;

  let response: Response;
  try {
    response = await fetchFn(upstreamUrl, {
      method: "POST",
      headers: {
        Authorization: `Token ${execCtx.keys.deepgram}`,
        "Content-Type": contentTypeHeader,
      },
      body: requestBody,
      signal: AbortSignal.timeout(120_000),
    });
  } catch {
    if (isByok) {
      await service.recordByokUsageDurable(authContext, key, {
        accountId,
        featureId,
        modelId: targetModel.id,
        meters: {},
        status: "error",
      });
    } else if (hold) {
      await service.billing
        .reportDiscrepancy(
          authContext.productId,
          hold.id,
          "provider_outcome_unknown",
        )
        .catch(() => undefined);
    }
    throw new ServiceUnavailableException({ code: "PROVIDER_FAILED" });
  }

  if (!response.ok) {
    if (isByok) {
      await service.recordByokUsageDurable(authContext, key, {
        accountId,
        featureId,
        modelId: targetModel.id,
        meters: {},
        status: "error",
      });
      if (response.status === 401 || response.status === 403) {
        throw new HttpException({ code: "BYOK_PROVIDER_AUTH_FAILED" }, 401);
      }
      if (response.status === 429) {
        throw new HttpException({ code: "BYOK_PROVIDER_QUOTA_EXCEEDED" }, 429);
      }
      throw new ServiceUnavailableException({ code: "PROVIDER_FAILED" });
    }
    if (hold) {
      await service.outbox.enqueue(
        key,
        {
          holdId: hold.id,
          action: "commit",
          usage: { meters: {}, status: "error" },
        },
        { error: { code: "PROVIDER_FAILED" } },
      );
      void service.outbox.flush().catch(() => undefined);
    }
    const status =
      response.status >= 400 && response.status < 600 ? response.status : 503;
    throw new HttpException({ code: "PROVIDER_FAILED" }, status);
  }

  const data = (await response.json()) as {
    metadata?: { duration?: unknown; request_id?: unknown };
  };
  const rawDuration =
    typeof data?.metadata?.duration === "number" &&
    Number.isFinite(data.metadata.duration) &&
    data.metadata.duration >= 0
      ? data.metadata.duration
      : undefined;
  const billedSeconds =
    rawDuration !== undefined && rawDuration > 0 ? Math.ceil(rawDuration) : 0;
  const rawUsage = {
    ...(typeof data?.metadata?.request_id === "string"
      ? { requestId: data.metadata.request_id }
      : {}),
    ...(rawDuration !== undefined ? { duration: rawDuration } : {}),
  };

  if (isByok) {
    if (billedSeconds > 0) {
      await service.recordByokUsageDurable(authContext, key, {
        accountId,
        featureId,
        modelId: targetModel.id,
        meters: { audio_seconds: String(billedSeconds) },
        rawUsage,
        status: "ok",
      });
    }
  } else if (hold) {
    if (billedSeconds === 0) {
      await service.outbox.enqueue(
        key,
        {
          holdId: hold.id,
          action: "release",
        },
        data,
      );
    } else {
      await service.outbox.enqueue(
        key,
        {
          holdId: hold.id,
          action: "commit",
          usage: {
            meters: { audio_seconds: String(billedSeconds) },
            rawUsage,
            status: "ok",
          },
        },
        data,
      );
    }
    void service.outbox.flush().catch(() => undefined);
  }
  return data;
}

function zUrlBody(body: unknown): { url: string } {
  if (
    !body ||
    typeof body !== "object" ||
    typeof (body as { url?: unknown }).url !== "string"
  ) {
    throw new BadRequestException({ code: "INVALID_REQUEST" });
  }
  const raw = (body as { url: string }).url.trim();
  if (!raw) {
    throw new BadRequestException({ code: "INVALID_REQUEST" });
  }
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new BadRequestException({ code: "INVALID_REQUEST" });
    }
  } catch (error) {
    if (error instanceof BadRequestException) throw error;
    throw new BadRequestException({ code: "INVALID_REQUEST" });
  }
  return { url: raw };
}

export async function handleDeepgramLiveUpgrade(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  service: GatewayService,
  wss: WebSocketServer,
  options?: { upstreamBaseUrl?: string; heartbeatIntervalMs?: number },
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
  let featureId: string;
  let targetModel: { id: string; provider: string; model: string };
  let execCtx: Awaited<ReturnType<GatewayService["resolveExecutionContext"]>>;

  try {
    const ticket = url.searchParams.get("ticket")?.trim();
    if (ticket) {
      authContext = await service.wsTickets.consume(ticket, "stt");
    } else {
      const token = extractDeepgramApiKey(
        headerValue(req.headers, "authorization"),
      );
      authContext = await service.auth.authenticate(token);
    }
    const headerAccountId = headerValue(req.headers, "x-billing-account-id");
    const headerFeatureId = headerValue(req.headers, "x-billing-feature-id");
    const byokMode = parseByokModeHeader(
      headerValue(req.headers, "x-billing-byok-mode"),
    );
    const byokApiKey = headerValue(req.headers, "x-byok-api-key");
    const requestedModel = url.searchParams.get("model")?.trim() || undefined;

    const resolved = await service.resolveSttTarget(
      authContext,
      "deepgram",
      requestedModel,
      headerAccountId,
      headerFeatureId,
    );
    accountId = resolved.accountId;
    featureId = resolved.featureId;
    targetModel = resolved.model;
    execCtx = await service.resolveExecutionContext(
      authContext,
      accountId,
      "deepgram",
      byokMode,
      byokApiKey,
    );
  } catch (error) {
    const info = toHttpErrorInfo(error);
    writeWsHttpError(socket, info.status, info.code);
    return;
  }

  const isByok = execCtx.mode === "byok";
  const explicitKey = headerValue(req.headers, "idempotency-key");
  const requestKey = explicitKey ?? `dg_${randomUUID().replace(/-/g, "")}`;
  let hold: { id: string } | undefined;

  try {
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
          query: url.searchParams.toString(),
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
            meters: { audio_seconds: INITIAL_HOLD_AUDIO_SECONDS },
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
        writeWsHttpError(socket, 409, "REQUEST_IN_PROGRESS");
        return;
      }
    }
  } catch (error) {
    const info = toHttpErrorInfo(error);
    writeWsHttpError(socket, info.status, info.code);
    return;
  }

  const upstreamUrl = buildDeepgramUpstreamUrl(
    "ws",
    url.searchParams,
    targetModel.model,
    options?.upstreamBaseUrl ?? execCtx.configs.deepgram?.baseUrl,
  );
  const sampleRate = Number(url.searchParams.get("sample_rate") ?? "16000");
  const channels = Number(url.searchParams.get("channels") ?? "1");
  const encoding = url.searchParams.get("encoding") ?? "linear16";

  const upstream = new WebSocket(upstreamUrl, {
    headers: {
      Authorization: `Token ${execCtx.keys.deepgram}`,
    },
  });

  let upstreamOpened = false;
  let settled = false;
  let clientAborted = false;
  let totalAudioBytes = 0;
  let metadataDuration: number | undefined;
  let metadataRequestId: string | undefined;
  let clientWs: WebSocket | undefined;
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  const heartbeatMs = options?.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS;

  const finalizeUsage = async (status: "ok" | "partial" | "error") => {
    if (settled) return;
    settled = true;
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = undefined;
    }
    const fallbackSeconds = estimatePcmDurationSeconds(
      totalAudioBytes,
      sampleRate,
      channels,
      encoding,
    );
    const billedSeconds =
      metadataDuration !== undefined
        ? Math.ceil(metadataDuration)
        : fallbackSeconds;
    const meters: Record<string, string> =
      billedSeconds > 0 ? { audio_seconds: String(billedSeconds) } : {};
    const rawUsage: Record<string, unknown> = {
      ...(metadataRequestId ? { requestId: metadataRequestId } : {}),
      ...(metadataDuration !== undefined
        ? { duration: metadataDuration }
        : { fallbackDurationSeconds: fallbackSeconds, totalAudioBytes }),
    };

    if (isByok) {
      if (billedSeconds === 0 && status === "ok") return;
      await service.recordByokUsageDurable(authContext, requestKey, {
        accountId,
        featureId,
        modelId: targetModel.id,
        meters,
        rawUsage,
        status,
      });
    } else if (hold) {
      if (billedSeconds === 0) {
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
            usage: {
              meters,
              rawUsage,
              status,
            },
          },
          { done: true },
        );
      }
      void service.outbox.flush().catch(() => undefined);
    }
  };

  const onPreUpgradeSocketClose = () => {
    if (upstreamOpened) return;
    clientAborted = true;
    socket.off("close", onPreUpgradeSocketClose);
    socket.off("end", onPreUpgradeSocketClose);
    socket.off("error", onPreUpgradeSocketClose);
    if (!socket.destroyed) {
      socket.destroy();
    }
    if (
      upstream.readyState === WebSocket.OPEN ||
      upstream.readyState === WebSocket.CONNECTING
    ) {
      upstream.terminate();
    }
    void finalizeUsage("error");
  };
  socket.once("close", onPreUpgradeSocketClose);
  socket.once("end", onPreUpgradeSocketClose);
  socket.once("error", onPreUpgradeSocketClose);

  upstream.once("unexpected-response", (_req, res) => {
    socket.off("close", onPreUpgradeSocketClose);
    socket.off("end", onPreUpgradeSocketClose);
    socket.off("error", onPreUpgradeSocketClose);
    const status =
      res.statusCode && res.statusCode >= 400 && res.statusCode < 600
        ? res.statusCode
        : 503;
    const mapped =
      isByok && (status === 401 || status === 403)
        ? { status: 401, code: "BYOK_PROVIDER_AUTH_FAILED" }
        : isByok && status === 429
          ? { status: 429, code: "BYOK_PROVIDER_QUOTA_EXCEEDED" }
          : { status, code: "PROVIDER_FAILED" };
    void finalizeUsage("error");
    writeWsHttpError(socket, mapped.status, mapped.code);
  });

  upstream.once("error", () => {
    socket.off("close", onPreUpgradeSocketClose);
    socket.off("end", onPreUpgradeSocketClose);
    socket.off("error", onPreUpgradeSocketClose);
    if (!upstreamOpened) {
      void finalizeUsage("error");
      writeWsHttpError(socket, 503, "PROVIDER_FAILED");
      return;
    }
    if (clientWs && clientWs.readyState === WebSocket.OPEN) {
      clientWs.close(1011, "Upstream error");
    }
    void finalizeUsage(
      metadataDuration !== undefined
        ? "ok"
        : totalAudioBytes > 0
          ? "partial"
          : "error",
    );
  });

  upstream.once("open", () => {
    socket.off("close", onPreUpgradeSocketClose);
    socket.off("end", onPreUpgradeSocketClose);
    socket.off("error", onPreUpgradeSocketClose);
    if (clientAborted || socket.destroyed || settled) {
      upstream.close();
      void finalizeUsage("error");
      return;
    }
    upstreamOpened = true;
    wss.handleUpgrade(req, socket, head, (ws) => {
      clientWs = ws;
      if (!isByok && hold) {
        heartbeatTimer = setInterval(() => {
          const elapsedSeconds = estimatePcmDurationSeconds(
            totalAudioBytes,
            sampleRate,
            channels,
            encoding,
          );
          void service.outbox.heartbeat(requestKey).catch(() => undefined);
          void service.billing
            .extendHold(authContext.productId, hold!.id, EXTEND_HOLD_SECONDS, {
              audio_seconds: String(
                elapsedSeconds + Number(INITIAL_HOLD_AUDIO_SECONDS),
              ),
            })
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
                      type: "Error",
                      description: code,
                    }),
                  );
                  ws.close(4000 + status, code);
                }
                if (
                  upstream.readyState === WebSocket.OPEN ||
                  upstream.readyState === WebSocket.CONNECTING
                ) {
                  upstream.close();
                }
                void finalizeUsage("partial");
              }
            });
        }, heartbeatMs);
      }

      ws.on("message", (data, isBinary) => {
        if (isBinary) {
          const byteLength = Buffer.isBuffer(data)
            ? data.byteLength
            : Array.isArray(data)
              ? data.reduce((sum, buf) => sum + buf.byteLength, 0)
              : data.byteLength;
          totalAudioBytes += byteLength;
        }
        if (upstream.readyState === WebSocket.OPEN) {
          upstream.send(data, { binary: isBinary });
        }
      });

      upstream.on("message", (data, isBinary) => {
        if (!isBinary) {
          const text = data.toString();
          const meta = parseDeepgramMetadata(text);
          if (meta) {
            if (meta.duration !== undefined) metadataDuration = meta.duration;
            if (meta.requestId !== undefined)
              metadataRequestId = meta.requestId;
          }
        }
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(data, { binary: isBinary });
        }
      });

      ws.on("close", () => {
        if (
          upstream.readyState === WebSocket.OPEN ||
          upstream.readyState === WebSocket.CONNECTING
        ) {
          upstream.close();
        }
        void finalizeUsage(
          metadataDuration !== undefined
            ? "ok"
            : totalAudioBytes > 0
              ? "partial"
              : "ok",
        );
      });

      ws.on("error", () => {
        if (
          upstream.readyState === WebSocket.OPEN ||
          upstream.readyState === WebSocket.CONNECTING
        ) {
          upstream.close();
        }
        void finalizeUsage(
          metadataDuration !== undefined
            ? "ok"
            : totalAudioBytes > 0
              ? "partial"
              : "error",
        );
      });

      upstream.on("close", (code, reason) => {
        if (ws.readyState === WebSocket.OPEN) {
          const safeCode =
            code >= 1000 && code <= 4999 && code !== 1005 && code !== 1006
              ? code
              : 1000;
          ws.close(safeCode, reason.toString());
        }
        void finalizeUsage(
          metadataDuration !== undefined
            ? "ok"
            : totalAudioBytes > 0
              ? "partial"
              : "ok",
        );
      });
    });
  });
}
