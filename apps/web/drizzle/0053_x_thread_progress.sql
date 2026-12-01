ALTER TABLE outbound_actions ADD COLUMN thread_post_ids text[] NOT NULL DEFAULT '{}';
ALTER TABLE outbound_actions ADD COLUMN thread_started_at timestamptz;
ALTER TABLE x_reply_credentials ADD COLUMN subscription_type text;
