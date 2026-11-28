ALTER TABLE x_reply_credentials
  ADD COLUMN oauth_scopes text[] NOT NULL DEFAULT '{}',
  ADD COLUMN dm_enabled_at timestamptz,
  ADD COLUMN dm_reply_mode text NOT NULL DEFAULT 'disabled' CHECK (dm_reply_mode IN ('disabled','approval','automatic')),
  ADD COLUMN dm_replies_since timestamptz,
  ADD COLUMN dm_automatic_since timestamptz,
  ADD COLUMN dm_page_token text,
  ADD COLUMN dm_watermark text,
  ADD COLUMN dm_high_water text,
  ADD COLUMN dm_polled_at timestamptz,
  ADD COLUMN dm_poll_result text;

CREATE TABLE x_dm_threads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  account_id text NOT NULL,
  conversation_id text NOT NULL,
  peer_id text NOT NULL,
  identity_id uuid NOT NULL REFERENCES person_identities(id),
  peer_handle text,
  opted_out_event_id text,
  last_message_at timestamptz NOT NULL,
  UNIQUE (agent_id, account_id, conversation_id),
  UNIQUE (id,agent_id,account_id)
);

CREATE TABLE x_dm_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_id uuid NOT NULL,
  agent_id uuid NOT NULL,
  account_id text NOT NULL,
  connection_id uuid NOT NULL,
  event_id text NOT NULL,
  sender_id text NOT NULL,
  body text NOT NULL,
  occurred_at timestamptz NOT NULL,
  status text NOT NULL,
  review_required boolean NOT NULL DEFAULT false,
  draft text,
  intent_id uuid UNIQUE REFERENCES action_intents(id) ON DELETE SET NULL,
  FOREIGN KEY (thread_id, agent_id, account_id) REFERENCES x_dm_threads(id,agent_id,account_id) ON DELETE CASCADE,
  UNIQUE (agent_id, account_id, event_id)
);
CREATE INDEX x_dm_thread_history ON x_dm_messages(thread_id, occurred_at, event_id);
CREATE INDEX x_dm_waiting ON x_dm_messages(agent_id, connection_id) WHERE status = 'received';
