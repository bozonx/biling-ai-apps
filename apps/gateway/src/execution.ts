import { getAiProviderCostMode } from "@billing/contracts";
import { createHash } from "node:crypto";
import {
  ConflictException,
  HttpException,
  ServiceUnavailableException,
} from "@nestjs/common";
import type { ByokMode } from "@billing/contracts";
import type { GatewayAuthContext } from "./auth.js";
import type { GatewayService } from "./gateway.service.js";
import type { MeteredUsagePayload } from "./provider-usage.js";

type ExecutionCredentials = Awaited<
  ReturnType<GatewayService["resolveExecutionContext"]>
>;
type HoldEstimate = Pick<
  MeteredUsagePayload,
  "meters" | "dimensions" | "items"
>;
type UsageTarget = { accountId: string; featureId: string; modelId?: string };
type ProviderError = { status: number; code: string };

export interface ExecutionOptions {
  authContext: GatewayAuthContext;
  idempotencyKey: string;
  byokMode?: ByokMode;
  byokApiKey?: string;
  allowPurchasedCredits?: boolean;
  signal?: AbortSignal;
}

export interface OperationAdapter<Response> {
  estimateHold(): HoldEstimate;
  execute(context: {
    credentials: ExecutionCredentials;
    signal?: AbortSignal;
    captureUsage(usage: MeteredUsagePayload): Promise<void>;
  }): Promise<{ response: Response; usage?: MeteredUsagePayload }>;
  mapError?(error: unknown, byok: boolean): UpstreamFailure;
  lease?: Omit<HoldLease, "onError">;
}

export const clientDisconnected = {
  status: 499,
  code: "CLIENT_DISCONNECTED",
};

export class UpstreamFailure extends Error {
  constructor(
    readonly mapped: ProviderError,
    readonly outcomeUnknown = false,
  ) {
    super(mapped.code);
  }
}

export function requestFingerprint(value: object) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function cachedResponse(response: unknown) {
  if (!response) throw new ConflictException({ code: "REQUEST_IN_PROGRESS" });
  if (typeof response === "object" && "error" in response && response.error) {
    const value: unknown = response.error;
    if (
      value &&
      typeof value === "object" &&
      "status" in value &&
      typeof value.status === "number" &&
      "code" in value &&
      typeof value.code === "string"
    ) {
      throw new HttpException({ code: value.code }, value.status);
    }
    throw new ServiceUnavailableException({ code: "PROVIDER_FAILED" });
  }
  return response;
}

export async function beginMeteredExecution(
  service: GatewayService,
  options: ExecutionOptions,
  target: UsageTarget,
  fingerprint: string,
  estimateHold: () => HoldEstimate,
  mode: "platform" | "byok",
  replay = true,
) {
  const {
    authContext: { productId, actorId },
    idempotencyKey: key,
  } = options;
  if (options.signal?.aborted) {
    throw new HttpException(
      { code: clientDisconnected.code },
      clientDisconnected.status,
    );
  }
  const input = { ...target, ...(actorId ? { actorId } : {}) };
  if (mode === "byok") {
    if (!input.modelId) throw new Error("BYOK requires a resolved model");
    await service.billing
      .authorizeByok(productId, { ...input, modelId: input.modelId })
      .catch((error) => service.rethrowBilling(error));
    return { state: "byok" } as const;
  }

  if (options.allowPurchasedCredits)
    fingerprint = requestFingerprint({
      fingerprint,
      allowPurchasedCredits: true,
    });
  const existing = await service.outbox.findExisting(key);
  if (existing) {
    if (existing.fingerprint !== fingerprint)
      throw new ConflictException({ code: "IDEMPOTENCY_CONFLICT" });
    return {
      state: "cached",
      response: cachedResponse(replay ? existing.response : null),
    } as const;
  }
  if (options.signal?.aborted) {
    throw new HttpException(
      { code: clientDisconnected.code },
      clientDisconnected.status,
    );
  }
  const { hold, model } = await service.billing
    .reserveMetered(
      productId,
      {
        ...input,
        ...estimateHold(),
        ...(options.allowPurchasedCredits
          ? { allowPurchasedCredits: true }
          : {}),
      },
      key,
    )
    .catch((error) => service.rethrowBilling(error));
  const prior = await service.outbox.begin(
    key,
    fingerprint,
    hold.id,
    productId,
  );
  if (!prior.created) {
    return {
      state: "cached",
      response: cachedResponse(replay ? prior.response : null),
    } as const;
  }
  return { state: "platform", hold, model } as const;
}

export async function settleMeteredExecution(
  service: GatewayService,
  { authContext, idempotencyKey: key }: ExecutionOptions,
  usageTarget: UsageTarget & { modelId: string },
  holdId: string | undefined,
  usage: MeteredUsagePayload | undefined,
  response: unknown,
) {
  if (holdId) {
    await service.outbox.enqueue(
      key,
      usage
        ? { holdId, action: "commit", usage }
        : { holdId, action: "release" },
      response,
    );
    void service.outbox.flush().catch(() => undefined);
  } else if (usage) {
    const { meters, dimensions, items, rawUsage, status } = usage;
    await service.recordByokUsageDurable(authContext, key, {
      ...usageTarget,
      meters,
      ...(dimensions ? { dimensions } : {}),
      ...(items ? { items } : {}),
      ...(rawUsage ? { rawUsage } : {}),
      status: status ?? "ok",
    });
  }
}

interface HoldLease {
  intervalMs: number;
  extendSec?: number;
  estimateMeters?(): Record<string, string>;
  onError(error: unknown): void;
}

export function startHoldLease(
  service: GatewayService,
  productId: string,
  key: string,
  holdId: string,
  lease: HoldLease,
) {
  let running = false;
  let stopped = false;
  const timer = setInterval(() => {
    if (running || stopped) return;
    running = true;
    void (async () => {
      try {
        await Promise.all([
          service.outbox.heartbeat(key),
          service.billing.extendHold(
            productId,
            holdId,
            lease.extendSec,
            lease.estimateMeters?.(),
          ),
        ]);
      } catch (error) {
        if (!stopped) lease.onError(error);
      } finally {
        running = false;
      }
    })();
  }, lease.intervalMs);
  timer.unref();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

export async function executeOperation<Response>(
  service: GatewayService,
  options: ExecutionOptions,
  target: UsageTarget & { modelId: string; provider: string },
  fingerprint: string,
  adapter: OperationAdapter<Response>,
  resolvedCredentials?: ExecutionCredentials,
): Promise<Response> {
  const { authContext } = options;
  const { accountId, featureId, modelId, provider } = target;
  const usageTarget = { accountId, featureId, modelId };
  const credentials =
    resolvedCredentials ??
    (await service.resolveExecutionContext(
      authContext,
      accountId,
      provider,
      options.byokMode,
      options.byokApiKey,
    ));
  const execution = await beginMeteredExecution(
    service,
    options,
    usageTarget,
    fingerprint,
    adapter.estimateHold,
    credentials.mode,
  );
  if (execution.state === "cached") return execution.response as Response;
  return runMeteredOperation(
    service,
    options,
    {
      ...usageTarget,
      provider,
    },
    execution,
    adapter,
    credentials,
  );
}

export async function runMeteredOperation<Response>(
  service: GatewayService,
  options: ExecutionOptions,
  target: UsageTarget & { modelId: string; provider: string },
  execution: Extract<
    Awaited<ReturnType<typeof beginMeteredExecution>>,
    { state: "platform" | "byok" }
  >,
  adapter: Pick<OperationAdapter<Response>, "execute" | "mapError" | "lease">,
  credentials: ExecutionCredentials,
): Promise<Response> {
  const { authContext, idempotencyKey: key } = options;
  const { accountId, featureId, modelId, provider } = target;
  const usageTarget = { accountId, featureId, modelId };
  const hold = execution.state === "platform" ? execution.hold : undefined;

  const record = (usage: MeteredUsagePayload | undefined, response: unknown) =>
    settleMeteredExecution(
      service,
      options,
      usageTarget,
      hold?.id,
      usage,
      response,
    );

  if (options.signal?.aborted) {
    await record(undefined, { error: clientDisconnected });
    throw new HttpException(
      { code: clientDisconnected.code },
      clientDisconnected.status,
    );
  }

  const leaseAbort = adapter.lease && hold ? new AbortController() : undefined;
  const stopLease =
    adapter.lease && hold && leaseAbort
      ? startHoldLease(service, authContext.productId, key, hold.id, {
          ...adapter.lease,
          onError: (error) => leaseAbort.abort(error),
        })
      : undefined;
  const signal =
    options.signal && leaseAbort
      ? AbortSignal.any([options.signal, leaseAbort.signal])
      : (options.signal ?? leaseAbort?.signal);

  let captured: MeteredUsagePayload | undefined;
  let result;
  try {
    result = await adapter.execute({
      credentials,
      signal,
      async captureUsage(usage) {
        captured = usage;
        if (hold)
          await service.outbox.enqueue(
            key,
            { holdId: hold.id, action: "commit", usage },
            null,
          );
      },
    });
  } catch (error) {
    const failure =
      error instanceof UpstreamFailure
        ? error
        : (adapter.mapError?.(error, credentials.mode === "byok") ??
          new UpstreamFailure({ status: 503, code: "PROVIDER_FAILED" }, true));
    if (
      failure.mapped.code === clientDisconnected.code &&
      !failure.outcomeUnknown &&
      !captured
    ) {
      await record(undefined, { error: failure.mapped });
    } else if (captured) {
      await record(
        { ...captured, status: "partial" },
        { error: failure.mapped },
      );
    } else if (hold && failure.outcomeUnknown && options.signal?.aborted) {
      await service.outbox.enqueue(
        key,
        {
          holdId: hold.id,
          action: "report_discrepancy",
          reason: "client_disconnected",
        },
        { error: clientDisconnected },
      );
      void service.outbox.flush().catch(() => undefined);
    } else if (hold && failure.outcomeUnknown) {
      await service.billing
        .reportDiscrepancy(
          authContext.productId,
          hold.id,
          "provider_outcome_unknown",
        )
        .catch(() => undefined);
    } else {
      await record(
        {
          meters: {},
          status: "error",
          ...(hold && getAiProviderCostMode(provider) === "provider_cost"
            ? { providerCostNanos: "0" }
            : {}),
        },
        { error: failure.mapped },
      );
    }
    throw new HttpException(
      { code: failure.mapped.code },
      failure.mapped.status,
    );
  } finally {
    stopLease?.();
  }
  await record(result.usage, result.response);
  return result.response;
}
