import { createHash } from "node:crypto";
import { BillingHttpError } from "@billing/client";
import { ConflictException } from "@nestjs/common";
import type { Pool, PoolClient } from "pg";
import type { InternalBillingClient } from "./internal-client.js";
import type { MeteredUsagePayload } from "./provider-usage.js";
import type { Delivery } from "./outbox.js";

type JobRequest = Record<string, unknown>;
type ByokTarget = Parameters<InternalBillingClient["authorizeByok"]>[1] & {
  modelId: string;
};
type HoldEstimate = Parameters<InternalBillingClient["reserveMetered"]>[1];
type JobBilling =
  | { estimate: HoldEstimate; byok?: never }
  | { byok: ByokTarget; estimate?: never };
type JobOutcome =
  | { state: "pending" }
  | { state: "succeeded"; response: unknown; usage: MeteredUsagePayload }
  | { state: "failed" | "cancelled"; usage?: MeteredUsagePayload };

export interface AsyncProviderAdapter {
  // Submission must deduplicate retries with the same key, including after a timeout.
  submit(
    request: JobRequest,
    key: string,
    signal: AbortSignal,
  ): Promise<string>;
  poll(
    request: JobRequest,
    externalId: string,
    signal: AbortSignal,
  ): Promise<JobOutcome>;
  // Cancellation may be repeated and must leave terminal usage available via poll.
  cancel?(
    request: JobRequest,
    externalId: string,
    signal: AbortSignal,
  ): Promise<void>;
}

function scopedJobKey(productId: string, accountId: string, key: string) {
  return createHash("sha256")
    .update(JSON.stringify([productId, accountId, key]))
    .digest("hex");
}

interface JobRow {
  request_key: string;
  fingerprint: string;
  product_id: string;
  hold_id: string | null;
  byok_target: ByokTarget | null;
  adapter_id: string;
  request: JobRequest;
  external_id: string | null;
  result: unknown;
  deadline: Date;
  lease_version: string;
  cancel_requested: boolean;
}

export class ProviderJobs {
  private active?: Promise<void>;

  constructor(
    private readonly pool: Pool,
    private readonly billing: Pick<
      InternalBillingClient,
      "reserveMetered" | "extendHold" | "reportDiscrepancy" | "authorizeByok"
    >,
    private readonly adapters: ReadonlyMap<string, AsyncProviderAdapter>,
  ) {}

  async schedule(
    input: {
      key: string;
      fingerprint: string;
      productId: string;
      adapterId: string;
      // Persist only replayable input and credential references, never API keys.
      request: JobRequest;
      deadline: Date;
    } & JobBilling,
  ) {
    const {
      key,
      fingerprint: requestFingerprint,
      productId,
      adapterId,
      request,
      estimate,
      byok,
      deadline,
    } = input;
    if (!this.adapters.has(adapterId)) throw new Error("UNSUPPORTED_PROVIDER");
    const accountId = byok ? byok.accountId : estimate.accountId;
    const fingerprint = createHash("sha256")
      .update(JSON.stringify([adapterId, requestFingerprint, byok ?? null]))
      .digest("hex");
    const scopedKey = scopedJobKey(productId, accountId, key);
    const requestJson = JSON.stringify(request);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [scopedKey],
      );
      const previous = await this.findJob(
        client,
        productId,
        accountId,
        scopedKey,
      );
      if (previous) {
        if (previous.fingerprint !== fingerprint)
          throw new ConflictException({ code: "IDEMPOTENCY_CONFLICT" });
        await client.query("COMMIT");
        return { id: key, result: previous.result };
      }
      if (!(deadline.getTime() > Date.now()))
        throw new Error("INVALID_JOB_DEADLINE");
      let holdId: string | null = null;
      if (byok) {
        await this.billing.authorizeByok(productId, byok);
      } else {
        const { hold } = await this.billing.reserveMetered(
          productId,
          estimate,
          `async:${scopedKey}`,
        );
        holdId = hold.id;
      }
      await client.query(
        `INSERT INTO gateway.provider_job
          (request_key, fingerprint, product_id, account_id, hold_id, byok_target, adapter_id, request, deadline)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          scopedKey,
          fingerprint,
          productId,
          accountId,
          holdId,
          byok ? JSON.stringify(byok) : null,
          adapterId,
          requestJson,
          deadline,
        ],
      );
      await client.query("COMMIT");
      return { id: key, result: null };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  status(productId: string, accountId: string, key: string) {
    return this.findJob(
      this.pool,
      productId,
      accountId,
      scopedJobKey(productId, accountId, key),
    );
  }

  private async findJob(
    db: Pool | PoolClient,
    productId: string,
    accountId: string,
    scopedKey: string,
  ) {
    const { rows } = await db.query<Pick<JobRow, "fingerprint" | "result">>(
      "SELECT fingerprint, result FROM gateway.provider_job WHERE request_key=$1 AND product_id=$2 AND account_id=$3",
      [scopedKey, productId, accountId],
    );
    return rows[0] ?? null;
  }

  async requestCancellation(productId: string, accountId: string, key: string) {
    const updated = await this.pool.query(
      `UPDATE gateway.provider_job SET cancel_requested=true,due_at=now()
       WHERE request_key=$1 AND product_id=$2 AND account_id=$3 AND result IS NULL
         AND adapter_id=ANY($4::text[])`,
      [
        scopedJobKey(productId, accountId, key),
        productId,
        accountId,
        [...this.adapters]
          .filter(([, adapter]) => adapter.cancel)
          .map(([id]) => id),
      ],
    );
    return updated.rowCount === 1;
  }

  tick() {
    if (!this.adapters.size) return Promise.resolve();
    return (this.active ??= this.runOnce().finally(() => {
      this.active = undefined;
    }));
  }

  async close() {
    await this.active?.catch(() => undefined);
  }

  private async runOnce() {
    const {
      rows: [job],
    } = await this.pool.query<JobRow>(
      `UPDATE gateway.provider_job SET lease_until=now()+interval '60 seconds', lease_version=lease_version+1
       WHERE request_key=(
         SELECT request_key FROM gateway.provider_job
         WHERE result IS NULL AND due_at<=now() AND (lease_until IS NULL OR lease_until<=now())
           AND adapter_id=ANY($1::text[])
         ORDER BY due_at FOR UPDATE SKIP LOCKED LIMIT 1)
       RETURNING *`,
      [[...this.adapters.keys()]],
    );
    if (!job) return;
    const adapter = this.adapters.get(job.adapter_id)!;
    try {
      if (job.deadline.getTime() <= Date.now()) {
        if (job.hold_id && job.lease_version !== "1")
          await this.billing.reportDiscrepancy(
            job.product_id,
            job.hold_id,
            "provider_outcome_unknown",
          );
        await this.finish(job, { error: { code: "PROVIDER_FAILED" } });
        return;
      }
      if (
        job.cancel_requested &&
        !job.external_id &&
        job.lease_version === "1"
      ) {
        await this.finish(job, { cancelled: true });
        return;
      }
      try {
        if (job.hold_id)
          await this.billing.extendHold(job.product_id, job.hold_id, 120);
      } catch (error) {
        if (
          !job.external_id ||
          !(error instanceof BillingHttpError) ||
          (error.code !== "HOLD_EXPIRED" && error.code !== "HOLD_CLOSED")
        )
          throw error;
        // A submitted job can still be billed through the late commit path.
      }
      const signal = AbortSignal.timeout(15_000);
      if (!job.external_id) {
        const id = await adapter.submit(job.request, job.request_key, signal);
        await this.reschedule(job, id);
        return;
      }
      if (job.cancel_requested)
        await adapter.cancel?.(job.request, job.external_id, signal);
      const outcome = await adapter.poll(job.request, job.external_id, signal);
      if (outcome.state === "pending") {
        await this.reschedule(job, job.external_id);
      } else {
        await this.finish(
          job,
          outcome.state === "succeeded"
            ? { data: outcome.response }
            : outcome.state === "cancelled"
              ? { cancelled: true }
              : { error: { code: "PROVIDER_FAILED" } },
          outcome.usage,
        );
      }
    } catch (error) {
      await this.reschedule(job, job.external_id);
      throw error;
    }
  }

  private async reschedule(job: JobRow, externalId: string | null) {
    await this.pool.query(
      `UPDATE gateway.provider_job SET external_id=$3,due_at=now()+interval '10 seconds',lease_until=NULL
       WHERE request_key=$1 AND lease_version=$2 AND result IS NULL`,
      [job.request_key, job.lease_version, externalId],
    );
  }

  private async finish(
    job: JobRow,
    result: unknown,
    usage?: MeteredUsagePayload,
  ) {
    const delivery: Delivery = job.hold_id
      ? usage
        ? { action: "commit", holdId: job.hold_id, usage }
        : { action: "release", holdId: job.hold_id }
      : {
          action: "byok_usage",
          idempotencyKey: `async:${job.request_key}`,
          payload: {
            ...job.byok_target!,
            meters: usage?.meters ?? {},
            items: usage?.items,
            dimensions: usage?.dimensions,
            rawUsage: usage?.rawUsage,
            status: usage ? (usage.status ?? "ok") : "error",
          },
        };
    const response = JSON.stringify(result);
    await this.pool.query(
      `WITH finished AS (
         UPDATE gateway.provider_job SET result=$3::jsonb,lease_until=NULL
         WHERE request_key=$1 AND lease_version=$2 AND result IS NULL
         RETURNING request_key,fingerprint,hold_id,product_id
       )
       INSERT INTO gateway.commit_outbox(request_key,fingerprint,hold_id,product_id,payload,response,state)
       SELECT 'async:' || request_key,fingerprint,hold_id,product_id,$4::jsonb,$3::jsonb,'pending' FROM finished`,
      [job.request_key, job.lease_version, response, JSON.stringify(delivery)],
    );
  }
}

export const ASYNC_PROVIDER_ADAPTERS: ReadonlyMap<
  string,
  AsyncProviderAdapter
> = new Map();
