import { ConflictException, Logger } from "@nestjs/common";
import { Pool } from "pg";
import { BillingHttpError } from "@billing/client";
import type { InternalBillingClient } from "./internal-client.js";

const CLEANUP_INTERVAL_MS = 10 * 60 * 1000;

export type OpenRouterReconciliation = {
  action: "reconcile_openrouter";
  holdId: string;
  generationId: string;
  deadline: number;
};

export type Delivery =
  | OpenRouterReconciliation
  | {
      holdId: string;
      action: "commit" | "release";
      usage?: Parameters<InternalBillingClient["commitMetered"]>[2];
    }
  | {
      action: "report_discrepancy";
      holdId: string;
      reason: "client_disconnected";
    }
  | {
      action: "byok_usage";
      idempotencyKey: string;
      payload: Parameters<InternalBillingClient["recordByokUsage"]>[1];
    };

export interface OutboxLogger {
  warn(message: string): void;
}

function formatDeliveryError(error: unknown): string {
  if (
    error instanceof BillingHttpError ||
    (error instanceof Error &&
      error.name === "BillingHttpError" &&
      "status" in error &&
      typeof (error as { status: unknown }).status === "number")
  ) {
    const httpError = error as { status: number; code?: string };
    return `Billing HTTP ${httpError.status}${httpError.code ? `: ${httpError.code}` : ""}`.slice(
      0,
      500,
    );
  }
  if (error instanceof Error) {
    return error.message
      .replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]")
      .slice(0, 500);
  }
  return "Billing delivery failed";
}

export class CommitOutbox {
  private activeFlush?: Promise<void>;
  private pendingReflush = false;
  private lastCleanupAt = 0;

  constructor(
    readonly pool: Pool,
    readonly billing: Pick<
      InternalBillingClient,
      "commitMetered" | "releaseHold" | "recordByokUsage" | "reportDiscrepancy"
    >,
    private readonly logger: OutboxLogger = new Logger(CommitOutbox.name),
    private readonly recoverOpenRouter?: (
      productId: string,
      generationId: string,
    ) => Promise<
      NonNullable<Parameters<InternalBillingClient["commitMetered"]>[2]>
    >,
  ) {}

  async initialize() {
    await this.pool.query("SELECT 1 FROM gateway.commit_outbox LIMIT 0");
  }

  async findExisting(
    key: string,
  ): Promise<{ fingerprint: string; response: unknown } | null> {
    const result = await this.pool.query(
      `SELECT fingerprint,response FROM gateway.commit_outbox WHERE request_key=$1`,
      [key],
    );
    const row = result.rows[0] as
      { fingerprint: string; response: unknown } | undefined;
    return row ?? null;
  }

  async begin(
    key: string,
    fingerprint: string,
    holdId: string,
    productId: string,
  ) {
    const inserted = await this.pool.query(
      `INSERT INTO gateway.commit_outbox(request_key,fingerprint,hold_id,product_id) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING request_key`,
      [key, fingerprint, holdId, productId],
    );
    const row = (
      await this.pool.query(
        `SELECT fingerprint,response FROM gateway.commit_outbox WHERE request_key=$1`,
        [key],
      )
    ).rows[0] as { fingerprint: string; response: unknown };
    if (row.fingerprint !== fingerprint)
      throw new ConflictException({ code: "IDEMPOTENCY_CONFLICT" });
    return { created: inserted.rowCount === 1, response: row.response };
  }

  async enqueue(key: string, delivery: Delivery, response: unknown) {
    await this.pool.query(
      `UPDATE gateway.commit_outbox SET payload=$2::jsonb,response=$3::jsonb,state='pending' WHERE request_key=$1`,
      [key, JSON.stringify(delivery), JSON.stringify(response)],
    );
  }

  async enqueueStandalone(
    key: string,
    fingerprint: string,
    delivery: Delivery,
    response: unknown,
    productId: string,
  ) {
    await this.pool.query(
      `INSERT INTO gateway.commit_outbox(request_key,fingerprint,hold_id,payload,response,state,product_id)
       VALUES($1,$2,NULL,$3::jsonb,$4::jsonb,'pending',$5)
       ON CONFLICT (request_key) DO UPDATE
       SET payload=EXCLUDED.payload,response=EXCLUDED.response,state='pending',next_attempt_at=now(),product_id=EXCLUDED.product_id`,
      [
        key,
        fingerprint,
        JSON.stringify(delivery),
        JSON.stringify(response),
        productId,
      ],
    );
  }

  async heartbeat(key: string): Promise<void> {
    await this.pool.query(
      `UPDATE gateway.commit_outbox SET heartbeat_at=now() WHERE request_key=$1 AND state='running'`,
      [key],
    );
  }

  async flush(): Promise<void> {
    if (this.activeFlush) {
      this.pendingReflush = true;
      return this.activeFlush;
    }
    const run = async () => {
      try {
        do {
          this.pendingReflush = false;
          await this.runFlushOnce();
        } while (this.pendingReflush);
      } finally {
        this.activeFlush = undefined;
      }
    };
    this.activeFlush = run();
    return this.activeFlush;
  }

  private async runFlushOnce(): Promise<void> {
    const stalled = await this.pool.query(
      `SELECT request_key,hold_id,product_id FROM gateway.commit_outbox WHERE hold_id IS NOT NULL AND state='running' AND COALESCE(heartbeat_at, created_at) < now()-interval '5 minutes' LIMIT 20`,
    );
    for (const row of stalled.rows as {
      request_key: string;
      hold_id: string;
      product_id: string | null;
    }[]) {
      if (row.product_id) {
        await this.billing
          .reportDiscrepancy(
            row.product_id,
            row.hold_id,
            "provider_outcome_unknown",
          )
          .catch((error: unknown) => {
            this.logger.warn(
              `Failed to report discrepancy for hold ${row.hold_id}: ${formatDeliveryError(error)}`,
            );
          });
      }
      await this.pool.query(
        `UPDATE gateway.commit_outbox SET state='unknown',response=COALESCE(response, '{"error":{"code":"PROVIDER_FAILED"}}'::jsonb) WHERE request_key=$1 AND state='running'`,
        [row.request_key],
      );
    }

    // Claim a batch in a short transaction so HTTP delivery never holds a DB connection.
    const claimed = await this.claimBatch();
    for (const row of claimed) {
      try {
        if (!row.product_id) {
          throw new Error("OUTBOX_PRODUCT_ID_MISSING");
        }
        if (row.payload.action === "byok_usage")
          await this.billing.recordByokUsage(
            row.product_id,
            row.payload.payload,
            row.payload.idempotencyKey,
          );
        else if (row.payload.action === "reconcile_openrouter") {
          const recon = row.payload;
          if (Date.now() >= recon.deadline || !this.recoverOpenRouter) {
            await this.billing.reportDiscrepancy(
              row.product_id,
              recon.holdId,
              "provider_outcome_unknown",
            );
          } else {
            const usage = await this.recoverOpenRouter(
              row.product_id,
              recon.generationId,
            );
            const commit: Delivery = {
              holdId: recon.holdId,
              action: "commit",
              usage,
            };
            await this.pool.query(
              "UPDATE gateway.commit_outbox SET payload=$2::jsonb WHERE request_key=$1",
              [row.request_key, JSON.stringify(commit)],
            );
            await this.billing.commitMetered(
              row.product_id,
              recon.holdId,
              usage,
            );
          }
        } else if (row.payload.action === "report_discrepancy")
          await this.billing.reportDiscrepancy(
            row.product_id,
            row.payload.holdId,
            row.payload.reason,
          );
        else if (row.payload.action === "release")
          await this.billing.releaseHold(row.product_id, row.payload.holdId);
        else
          await this.billing.commitMetered(
            row.product_id,
            row.payload.holdId,
            row.payload.usage!,
          );
        await this.pool.query(
          `UPDATE gateway.commit_outbox SET state='delivered',last_error=NULL WHERE request_key=$1`,
          [row.request_key],
        );
      } catch (error) {
        const errorText = formatDeliveryError(error);
        const nextAttempts = (row.attempts ?? 0) + 1;
        this.logger.warn(
          `Outbox delivery failed for ${row.request_key}: ${errorText}`,
        );
        await this.pool.query(
          `UPDATE gateway.commit_outbox SET attempts=attempts+1,last_error=$2,next_attempt_at=now()+interval '10 seconds' WHERE request_key=$1`,
          [row.request_key, errorText],
        );
        if (nextAttempts === 10 && row.hold_id && row.product_id) {
          await this.billing
            .reportDiscrepancy(row.product_id, row.hold_id, "delivery_delayed")
            .catch((reportError: unknown) => {
              this.logger.warn(
                `Failed to report delivery delay for hold ${row.hold_id}: ${formatDeliveryError(reportError)}`,
              );
            });
        }
      }
    }

    const now = Date.now();
    if (now - this.lastCleanupAt >= CLEANUP_INTERVAL_MS) {
      this.lastCleanupAt = now;
      await this.pool.query(
        `DELETE FROM gateway.commit_outbox WHERE (state='delivered' AND created_at < now()-interval '24 hours') OR (state='unknown' AND created_at < now()-interval '7 days')`,
      );
    }
  }

  private async claimBatch(): Promise<
    Array<{
      request_key: string;
      payload: Delivery;
      product_id: string | null;
      hold_id: string | null;
      attempts: number;
    }>
  > {
    const connection = await this.pool.connect();
    try {
      await connection.query("BEGIN");
      const rows = await connection.query(
        `SELECT request_key,payload,product_id,hold_id,attempts FROM gateway.commit_outbox WHERE state='pending' AND next_attempt_at<=now() ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 20`,
      );
      const claimed = rows.rows as Array<{
        request_key: string;
        payload: Delivery;
        product_id: string | null;
        hold_id: string | null;
        attempts: number;
      }>;
      if (claimed.length > 0) {
        const keys = claimed.map((row) => row.request_key);
        await connection.query(
          `UPDATE gateway.commit_outbox SET next_attempt_at=now()+interval '30 seconds' WHERE request_key = ANY($1::text[])`,
          [keys],
        );
      }
      await connection.query("COMMIT");
      return claimed;
    } catch (error) {
      await connection.query("ROLLBACK");
      throw error;
    } finally {
      connection.release();
    }
  }
}
