import { Pool } from "pg";
import type { InternalBillingClient } from "./internal-client.js";

export type Delivery =
  | {
      holdId: string;
      action: "commit" | "release";
      usage?: Parameters<InternalBillingClient["commitMetered"]>[2];
    }
  | {
      action: "byok_usage";
      idempotencyKey: string;
      payload: Parameters<InternalBillingClient["recordByokUsage"]>[1];
    };

export class CommitOutbox {
  constructor(
    readonly pool: Pool,
    readonly billing: Pick<
      InternalBillingClient,
      "commitMetered" | "releaseHold" | "recordByokUsage" | "reportDiscrepancy"
    >,
  ) {}

  async initialize() {
    await this.pool.query("SELECT 1 FROM gateway.commit_outbox LIMIT 0");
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
        `SELECT * FROM gateway.commit_outbox WHERE request_key=$1`,
        [key],
      )
    ).rows[0] as { fingerprint: string; response: unknown };
    if (row.fingerprint !== fingerprint)
      throw new Error("IDEMPOTENCY_CONFLICT");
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

  async flush() {
    const stalled = await this.pool.query(
      `SELECT hold_id,state,product_id FROM gateway.commit_outbox WHERE hold_id IS NOT NULL AND ((state IN ('running','unknown') AND COALESCE(heartbeat_at, created_at) < now()-interval '5 minutes') OR (state='pending' AND attempts>=10)) LIMIT 20`,
    );
    for (const row of stalled.rows as {
      hold_id: string;
      state: string;
      product_id: string | null;
    }[]) {
      if (!row.product_id) continue;
      await this.billing
        .reportDiscrepancy(
          row.product_id,
          row.hold_id,
          row.state !== "pending"
            ? "provider_outcome_unknown"
            : "delivery_delayed",
        )
        .catch(() => undefined);
    }
    await this.pool.query(
      `UPDATE gateway.commit_outbox SET state='unknown',response=COALESCE(response, '{"error":{"code":"PROVIDER_FAILED"}}'::jsonb) WHERE hold_id IS NOT NULL AND state='running' AND COALESCE(heartbeat_at, created_at) < now()-interval '5 minutes'`,
    );
    const connection = await this.pool.connect();
    try {
      await connection.query("BEGIN");
      const rows = await connection.query(
        `SELECT request_key,payload,product_id FROM gateway.commit_outbox WHERE state='pending' AND next_attempt_at<=now() ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 20`,
      );
      for (const row of rows.rows as {
        request_key: string;
        payload: Delivery;
        product_id: string | null;
      }[]) {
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
          else if (row.payload.action === "release")
            await this.billing.releaseHold(row.product_id, row.payload.holdId);
          else
            await this.billing.commitMetered(
              row.product_id,
              row.payload.holdId,
              row.payload.usage!,
            );
          await connection.query(
            `UPDATE gateway.commit_outbox SET state='delivered',last_error=NULL,api_key=NULL WHERE request_key=$1`,
            [row.request_key],
          );
        } catch {
          await connection.query(
            `UPDATE gateway.commit_outbox SET attempts=attempts+1,last_error='Billing delivery failed',next_attempt_at=now()+interval '10 seconds' WHERE request_key=$1`,
            [row.request_key],
          );
        }
      }
      await connection.query("COMMIT");
    } catch (error) {
      await connection.query("ROLLBACK");
      throw error;
    } finally {
      connection.release();
    }
  }
}
