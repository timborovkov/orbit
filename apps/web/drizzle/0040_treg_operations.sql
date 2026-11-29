ALTER TABLE agents ADD COLUMN treg_daily_cents integer CHECK(treg_daily_cents >= 0),
 ADD COLUMN treg_monthly_cents integer CHECK(treg_monthly_cents >= 0);
CREATE TABLE treg_operations (
  id text PRIMARY KEY,
  contract jsonb NOT NULL
);
CREATE TABLE treg_usage (
  intent_id uuid PRIMARY KEY REFERENCES action_intents(id) ON DELETE CASCADE,
  agent_id uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  reserved_micro bigint NOT NULL CHECK(reserved_micro >= 0),
  charged_micro bigint CHECK(charged_micro >= 0),
  provider_call_id text
);
CREATE INDEX treg_usage_agent_time ON treg_usage(agent_id, created_at);
