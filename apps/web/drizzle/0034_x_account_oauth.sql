ALTER TABLE x_reply_credentials
  ADD COLUMN encrypted_refresh_token text,
  ADD COLUMN expires_at timestamptz,
  ADD COLUMN revoked_at timestamptz,
  ADD COLUMN ai_reply_approved_at timestamptz,
  ADD COLUMN ai_reply_approved_by text;

CREATE TABLE x_oauth_attempts (
  agent_id uuid PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE,
  state_hash text NOT NULL UNIQUE,
  encrypted_verifier text NOT NULL,
  admin_binding text NOT NULL,
  expires_at timestamptz NOT NULL
);

ALTER TABLE x_reply_credentials
  ADD COLUMN connection_id uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN mentions_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN mentions_since_id text,
  ADD COLUMN mentions_page_token text,
  ADD COLUMN mentions_high_water_id text,
  ADD COLUMN post_interval_hours integer CHECK (post_interval_hours BETWEEN 6 AND 168),
  ADD COLUMN post_automatic boolean NOT NULL DEFAULT false,
  ADD COLUMN post_public_material text NOT NULL DEFAULT '';

ALTER TABLE x_reply_credentials
  ADD COLUMN mentions_polled_at timestamptz,
  ADD COLUMN mentions_poll_result text;
