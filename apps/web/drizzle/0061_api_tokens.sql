CREATE TABLE api_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  display_prefix text NOT NULL,
  scope text NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  last_used_at timestamptz,
  revoked_at timestamptz,
  window_start timestamptz NOT NULL DEFAULT now(),
  window_requests integer NOT NULL DEFAULT 0,
  CONSTRAINT api_tokens_scope CHECK (scope IN ('read', 'operate', 'admin'))
);

CREATE UNIQUE INDEX api_tokens_active_name_idx ON api_tokens (name) WHERE revoked_at IS NULL;
