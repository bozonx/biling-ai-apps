CREATE TABLE gateway.chat_requests (
    request_key TEXT PRIMARY KEY,
    started_at TIMESTAMPTZ,
    cancelled_at TIMESTAMPTZ,
    finished_at TIMESTAMPTZ
);
