ALTER TABLE "ModelPriceItem" ADD COLUMN "billingIncrement" BIGINT CHECK ("billingIncrement" > 0);
ALTER TABLE "UsageEvent" ADD COLUMN "usageItems" JSONB, ADD COLUMN "billableItems" JSONB;

CREATE TABLE gateway.provider_job (
  request_key TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL,
  product_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  hold_id UUID,
  byok_target JSONB,
  adapter_id TEXT NOT NULL,
  request JSONB NOT NULL,
  external_id TEXT,
  result JSONB,
  cancel_requested BOOLEAN NOT NULL DEFAULT false,
  due_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deadline TIMESTAMPTZ NOT NULL,
  lease_until TIMESTAMPTZ,
  lease_version BIGINT NOT NULL DEFAULT 0,
  CHECK ((hold_id IS NULL) <> (byok_target IS NULL))
);

CREATE INDEX provider_job_due ON gateway.provider_job (due_at) WHERE result IS NULL;
