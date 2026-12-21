CREATE TABLE agent_treg_credentials (
  agent_id uuid PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE,
  encrypted_key text NOT NULL
);
