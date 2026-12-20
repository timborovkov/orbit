-- Browser channels: per-agent site accounts, saved log-in profiles, one live session per agent
-- and step history for replay. Secrets and profiles are encrypted by the application.
CREATE TABLE browser_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  site text NOT NULL CHECK (site IN ('x', 'reddit')),
  -- The log-in identifier, which can be an email; handle is the public name on the site.
  username text NOT NULL CHECK (length(username) BETWEEN 1 AND 120),
  handle text NOT NULL CHECK (handle ~ '^[a-z0-9_-]{1,40}$'),
  encrypted_password text NOT NULL,
  encrypted_totp_secret text,
  automation_disclosed boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'unknown'
    CHECK (status IN ('unknown', 'active', 'needs_login', 'challenge', 'failed')),
  status_detail text,
  checked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (agent_id, site)
);
-- Coordination checks look up other agents' accounts on the same site by handle.
CREATE INDEX browser_accounts_site_handle ON browser_accounts (site, handle);

CREATE TABLE browser_profiles (
  agent_id uuid PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE,
  encrypted_state text NOT NULL,
  -- Raised when a site's account is removed. A session saves its profile without the sites
  -- reset after it opened, so it cannot write back a removed account's cookies.
  generation integer NOT NULL DEFAULT 0,
  site_resets jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- At most one browser session per agent. A lease that is not renewed expires on its own.
CREATE TABLE browser_leases (
  agent_id uuid PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE,
  session_id uuid NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('task', 'submit', 'login', 'takeover')),
  holder text NOT NULL,
  acquired_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);

CREATE TABLE browser_steps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  session_id uuid NOT NULL,
  run_id uuid,
  intent_id uuid,
  site text NOT NULL,
  purpose text NOT NULL,
  step integer NOT NULL,
  action text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  url text,
  screenshot_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (session_id, step)
);
CREATE INDEX browser_steps_agent_created ON browser_steps (agent_id, created_at DESC);
CREATE INDEX browser_steps_created ON browser_steps (created_at) WHERE screenshot_key IS NOT NULL;
