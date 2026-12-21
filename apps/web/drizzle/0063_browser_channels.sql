-- Browser channels: per-agent sites and site accounts, saved log-in profiles, one live session
-- per agent and step history for replay. Secrets and profiles are encrypted by the application.

-- Sites an administrator added to an agent beyond the built-in X and Reddit. A site is its
-- domain; the agent may navigate it and its subdomains, and writes follow write_mode.
CREATE TABLE browser_sites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  domain text NOT NULL CHECK (length(domain) <= 253 AND domain ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$'),
  home_url text NOT NULL CHECK (length(home_url) <= 2048),
  login_url text CHECK (length(login_url) <= 2048),
  write_mode text NOT NULL DEFAULT 'read' CHECK (write_mode IN ('read', 'ask', 'full')),
  writes_per_hour integer NOT NULL DEFAULT 10 CHECK (writes_per_hour BETWEEN 1 AND 120),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (agent_id, domain)
);

-- Read any public site: other public pages, without logging in and without writing anything.
ALTER TABLE agents ADD COLUMN browser_open_web boolean NOT NULL DEFAULT false;

CREATE TABLE browser_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  -- 'x', 'reddit' or the domain of one of the agent's browser_sites.
  site text NOT NULL CHECK (site IN ('x', 'reddit') OR site ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$'),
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
