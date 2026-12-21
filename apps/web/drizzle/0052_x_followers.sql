CREATE TABLE x_follower_sync (
  agent_id uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  account_id text NOT NULL,
  generation uuid NOT NULL DEFAULT gen_random_uuid(),
  cursor text,
  synced_at timestamptz,
  PRIMARY KEY (agent_id, account_id)
);
CREATE TABLE x_followers (
  agent_id uuid NOT NULL,
  account_id text NOT NULL,
  target_id text NOT NULL,
  username text NOT NULL,
  generation uuid NOT NULL,
  pending_since timestamptz,
  PRIMARY KEY (agent_id, account_id, target_id),
  FOREIGN KEY(agent_id, account_id) REFERENCES x_follower_sync ON DELETE CASCADE
);
