ALTER TABLE jobs ADD COLUMN priority integer NOT NULL DEFAULT 0;
ALTER TABLE email_messages ADD COLUMN ingested_at timestamptz;

CREATE TABLE routine_responses (
  agent_id uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  routine_id text NOT NULL,
  source_id uuid NOT NULL,
  conversation_key text NOT NULL,
  received_at timestamptz NOT NULL,
  occurred_at timestamptz NOT NULL,
  eligible_at timestamptz NOT NULL,
  run_id uuid REFERENCES simulation_runs(id) ON DELETE SET NULL,
  superseded_at timestamptz,
  sent_at timestamptz,
  PRIMARY KEY (agent_id, routine_id, source_id)
);
CREATE INDEX routine_responses_conversation
  ON routine_responses(agent_id, routine_id, conversation_key, occurred_at DESC, received_at DESC);
CREATE INDEX routine_responses_run ON routine_responses(run_id);

CREATE TABLE publication_metrics (
  outbound_id uuid NOT NULL REFERENCES outbound_actions(id) ON DELETE CASCADE,
  hours_after_post integer NOT NULL,
  observed_at timestamptz NOT NULL,
  impressions bigint,
  likes bigint,
  reposts bigint,
  replies bigint,
  PRIMARY KEY (outbound_id, hours_after_post)
);

ALTER TABLE x_reply_credentials
  ADD COLUMN own_replies_since_id text,
  ADD COLUMN own_replies_until_id text,
  ADD COLUMN own_replies_high_water_id text,
  ADD COLUMN own_replies_poll_result text,
  ADD COLUMN own_replies_polled_at timestamptz;
