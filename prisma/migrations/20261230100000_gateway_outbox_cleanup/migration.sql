ALTER TABLE gateway.commit_outbox DROP COLUMN IF EXISTS api_key;
CREATE INDEX IF NOT EXISTS commit_outbox_delivered_cleanup
  ON gateway.commit_outbox (created_at)
  WHERE state = 'delivered';
