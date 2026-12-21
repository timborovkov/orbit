-- Orbit as an OAuth 2.1 authorization server for hosted MCP clients.
-- Public clients only, PKCE is the proof. A client either registers itself
-- (RFC 7591) or is an https URL serving its Client ID Metadata Document, cached
-- here after a validated fetch. A grant is the administrator's consent; codes
-- and tokens store only SHA-256 hashes.
CREATE TABLE oauth_clients (
  client_id text PRIMARY KEY,
  kind text NOT NULL DEFAULT 'registered',
  client_name text NOT NULL,
  redirect_uris text[] NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- Set at the first consent. Unconsented registrations expire after a day.
  authorized_at timestamptz,
  -- Metadata document clients: when the cached document was fetched and until
  -- when it may be used without fetching it again.
  metadata_fetched_at timestamptz,
  metadata_expires_at timestamptz,
  CONSTRAINT oauth_clients_kind CHECK (kind IN ('registered', 'metadata_document'))
);

CREATE INDEX oauth_clients_unauthorized_idx ON oauth_clients (created_at)
  WHERE authorized_at IS NULL AND kind = 'registered';

CREATE TABLE oauth_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id text NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  name text NOT NULL,
  scope text NOT NULL,
  resource text NOT NULL,
  redirect_uri text NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at timestamptz,
  window_start timestamptz NOT NULL DEFAULT now(),
  window_requests integer NOT NULL DEFAULT 0,
  -- Token endpoint requests count in a window of their own, so heavy API use
  -- (or a thief's) never blocks a refresh or hides a reused token.
  token_window_start timestamptz NOT NULL DEFAULT now(),
  token_window_requests integer NOT NULL DEFAULT 0,
  CONSTRAINT oauth_grants_scope CHECK (scope IN ('read', 'operate', 'admin'))
);

CREATE INDEX oauth_grants_client_idx ON oauth_grants (client_id);
CREATE INDEX oauth_grants_created_idx ON oauth_grants (created_at DESC);

CREATE TABLE oauth_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code_hash text NOT NULL UNIQUE,
  grant_id uuid NOT NULL REFERENCES oauth_grants(id) ON DELETE CASCADE,
  redirect_uri text NOT NULL,
  code_challenge text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);

CREATE INDEX oauth_codes_grant_idx ON oauth_codes (grant_id);
CREATE INDEX oauth_codes_expires_idx ON oauth_codes (expires_at);

CREATE TABLE oauth_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash text NOT NULL UNIQUE,
  grant_id uuid NOT NULL REFERENCES oauth_grants(id) ON DELETE CASCADE,
  kind text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  -- A refresh token is single-use: set when it is rotated.
  used_at timestamptz,
  revoked_at timestamptz,
  CONSTRAINT oauth_tokens_kind CHECK (kind IN ('access', 'refresh'))
);

CREATE INDEX oauth_tokens_grant_idx ON oauth_tokens (grant_id);
CREATE INDEX oauth_tokens_expires_idx ON oauth_tokens (expires_at);
