-- An agent's working life as one durable session. A session owns an append-only log, an
-- inbox and the plan and notes the agent keeps. It holds one queue job at a time, which
-- either runs it now or wakes it later.
CREATE TABLE agent_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  configuration_id uuid NOT NULL REFERENCES agent_configurations(id) ON DELETE CASCADE,
  kind text NOT NULL CONSTRAINT agent_sessions_kind CHECK (kind IN ('mission', 'admin_chat', 'playground', 'evaluation', 'child')),
  -- External writes are recorded and suppressed whatever the agent's lifecycle.
  simulated boolean NOT NULL,
  status text NOT NULL DEFAULT 'awake'
    CONSTRAINT agent_sessions_status CHECK (status IN ('awake', 'sleeping', 'ended', 'failed')),
  parent_id uuid REFERENCES agent_sessions(id) ON DELETE CASCADE,
  -- The parent's tool call that started this child, so a retried call starts it once.
  parent_call text,
  objective text NOT NULL,
  plan text NOT NULL DEFAULT '',
  notes text NOT NULL DEFAULT '',
  -- Log entries before this one are represented by `summary` in the model's context.
  summary text NOT NULL DEFAULT '',
  context_from integer NOT NULL DEFAULT 1,
  next_seq integer NOT NULL DEFAULT 1,
  report text,
  wake_at timestamptz,
  wake_reason text,
  job_id uuid REFERENCES jobs(id) ON DELETE SET NULL,
  -- Rotated whenever a worker takes the session, which fences off the previous one.
  execution_token uuid,
  spend_micros bigint NOT NULL DEFAULT 0,
  -- Model failures in a row.
  failures integer NOT NULL DEFAULT 0,
  last_error text,
  actor text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  CONSTRAINT agent_sessions_child CHECK ((kind = 'child') = (parent_id IS NOT NULL AND parent_call IS NOT NULL)),
  CONSTRAINT agent_sessions_ended CHECK ((status IN ('ended', 'failed')) = (ended_at IS NOT NULL)),
  CONSTRAINT agent_sessions_parent_call UNIQUE (parent_id, parent_call)
);

CREATE INDEX agent_sessions_agent_idx ON agent_sessions (agent_id, created_at DESC);
-- An agent has one mission session for its whole life.
CREATE UNIQUE INDEX agent_sessions_mission_idx ON agent_sessions (agent_id) WHERE kind = 'mission';
CREATE INDEX agent_sessions_open_idx ON agent_sessions (updated_at)
  WHERE status IN ('awake', 'sleeping');

CREATE TABLE session_entries (
  session_id uuid NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
  seq integer NOT NULL,
  kind text NOT NULL CONSTRAINT session_entries_kind CHECK (kind IN ('events', 'assistant', 'tools')),
  message jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (session_id, seq)
);

CREATE TABLE session_inbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
  -- Unique per session, so a provider event or a retry is delivered once.
  key text NOT NULL,
  source text NOT NULL
    CONSTRAINT session_inbox_source CHECK (source IN ('administrator', 'orbit', 'external')),
  type text NOT NULL,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- The log entry that showed it to the agent.
  delivered_seq integer,
  CONSTRAINT session_inbox_key UNIQUE (session_id, key)
);

CREATE INDEX session_inbox_waiting_idx ON session_inbox (session_id, created_at)
  WHERE delivered_seq IS NULL;

-- Written before a tool executes. A call found `started` after a crash may have taken effect.
CREATE TABLE session_tool_calls (
  session_id uuid NOT NULL,
  seq integer NOT NULL,
  position integer NOT NULL,
  call_id text NOT NULL,
  tool text NOT NULL,
  input jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CONSTRAINT session_tool_calls_status CHECK (status IN ('pending', 'started', 'done')),
  output jsonb,
  PRIMARY KEY (session_id, seq, position),
  FOREIGN KEY (session_id, seq) REFERENCES session_entries(session_id, seq) ON DELETE CASCADE
);

ALTER TABLE action_intents ADD COLUMN session_id uuid
  REFERENCES agent_sessions(id) ON DELETE SET NULL;
-- The tool call that proposed the action, so a call repeated after a crash is recognised even
-- when the idempotency key names the target.
ALTER TABLE action_intents ADD COLUMN call_key text;
-- When a response may be delivered at the earliest. An approval does not move it.
ALTER TABLE action_intents ADD COLUMN not_before timestamptz;
CREATE UNIQUE INDEX action_intents_call_idx ON action_intents (agent_id, call_key)
  WHERE call_key IS NOT NULL;
ALTER TABLE policy_decisions ADD COLUMN session_id uuid
  REFERENCES agent_sessions(id) ON DELETE SET NULL;
CREATE INDEX action_intents_session_idx ON action_intents (session_id) WHERE session_id IS NOT NULL;
CREATE INDEX policy_decisions_session_idx ON policy_decisions (session_id)
  WHERE session_id IS NOT NULL;
