import { Pool } from "pg";
import { BillingClient } from "@billing/client";

export type Delivery =
  | {
      holdId: string;
      action: "commit" | "release";
      usage?: Parameters<BillingClient["commitMetered"]>[2];
    }
  | {
      action: "byok_usage";
      idempotencyKey: string;
      payload: Parameters<BillingClient["recordByokUsage"]>[0];
    };
export class CommitOutbox {
  constructor(
    readonly pool: Pool,
    readonly billing: BillingClient,
  ) {}
  async initialize() {
    await this.pool.query("SELECT 1 FROM gateway.commit_outbox LIMIT 0");
  }

  async begin(
    key: string,
    fingerprint: string,
    holdId: string,
    apiKey: string,
  ) {
    const inserted = await this.pool.query(
      `INSERT INTO gateway.commit_outbox(request_key,fingerprint,hold_id,api_key) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING request_key`,
      [key, fingerprint, holdId, apiKey],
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
    apiKey: string,
  ) {
    await this.pool.query(
      `INSERT INTO gateway.commit_outbox(request_key,fingerprint,hold_id,payload,response,state,api_key)
       VALUES($1,$2,NULL,$3::jsonb,$4::jsonb,'pending',$5)
       ON CONFLICT (request_key) DO UPDATE
       SET payload=EXCLUDED.payload,response=EXCLUDED.response,state='pending',next_attempt_at=now(),api_key=EXCLUDED.api_key`,
      [
        key,
        fingerprint,
        JSON.stringify(delivery),
        JSON.stringify(response),
        apiKey,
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
      `SELECT hold_id,state,api_key FROM gateway.commit_outbox WHERE hold_id IS NOT NULL AND ((state IN ('running','unknown') AND COALESCE(heartbeat_at, created_at) < now()-interval '5 minutes') OR (state='pending' AND attempts>=10)) LIMIT 20`,
    );
    for (const row of stalled.rows as {
      hold_id: string;
      state: string;
      api_key: string | null;
    }[]) {
      if (!row.api_key) continue;
      await this.billing
        .reportDiscrepancy(
          row.hold_id,
          row.api_key,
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
        `SELECT request_key,payload,api_key FROM gateway.commit_outbox WHERE state='pending' AND next_attempt_at<=now() ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 20`,
      );
      for (const row of rows.rows as {
        request_key: string;
        payload: Delivery;
        api_key: string | null;
      }[]) {
        try {
          if (!row.api_key) {
            throw new Error("OUTBOX_API_KEY_MISSING");
          }
          if (row.payload.action === "byok_usage")
            await this.billing.recordByokUsage(
              row.payload.payload,
              row.api_key,
              row.payload.idempotencyKey,
            );
          else if (row.payload.action === "release")
            await this.billing.release(row.payload.holdId, row.api_key);
          else
            await this.billing.commitMetered(
              row.payload.holdId,
              row.api_key,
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
