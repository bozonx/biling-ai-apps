ALTER TABLE gateway.commit_outbox ADD COLUMN heartbeat_at TIMESTAMPTZ NOT NULL DEFAULT now();
