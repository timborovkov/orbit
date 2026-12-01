CREATE TABLE x_following_sync (
  agent_id uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  account_id text NOT NULL,
  generation uuid NOT NULL DEFAULT gen_random_uuid(),
  cursor text,
  synced_at timestamptz,
  reviewed_at timestamptz,
  PRIMARY KEY (agent_id, account_id)
);

CREATE TABLE x_following (
  agent_id uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  account_id text NOT NULL,
  target_id text NOT NULL,
  username text NOT NULL,
  state text NOT NULL CHECK (state IN ('following','pending')),
  managed boolean NOT NULL DEFAULT false,
  pin_handle text,
  pinned boolean GENERATED ALWAYS AS (pin_handle IS NOT NULL) STORED,
  reason text,
  followed_at timestamptz,
  reviewed_at timestamptz,
  generation uuid,
  PRIMARY KEY (agent_id, account_id, target_id)
);

CREATE TABLE x_following_search_usage (
 agent_id uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
 day date NOT NULL,
 requests integer NOT NULL,
 PRIMARY KEY(agent_id,day)
);

CREATE TABLE x_following_dispatch (
  intent_id uuid PRIMARY KEY REFERENCES action_intents(id) ON DELETE CASCADE,
  agent_id uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  account_id text NOT NULL,
  target_id text NOT NULL,
  action_type text NOT NULL,
  UNIQUE (agent_id, account_id, target_id)
);
