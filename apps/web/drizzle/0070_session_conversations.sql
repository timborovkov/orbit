-- Playground, administrator chat and evaluations run as agent sessions.

-- The answer the model is writing now, for whoever is watching. Empty once the step is saved.
ALTER TABLE agent_sessions ADD COLUMN preview text NOT NULL DEFAULT '';
-- A mission and a chat outlive configuration versions, so each entry names the one it ran on.
ALTER TABLE session_entries ADD COLUMN configuration_id uuid
  REFERENCES agent_configurations(id) ON DELETE SET NULL;
UPDATE session_entries e SET configuration_id = s.configuration_id
FROM agent_sessions s WHERE s.id = e.session_id;

-- An administrator has one open chat with each agent.
CREATE UNIQUE INDEX agent_sessions_admin_chat_idx ON agent_sessions (agent_id, actor)
  WHERE kind = 'admin_chat' AND status <> 'ended';

-- Configuration changes an agent suggested in a chat. Only an administrator applies one.
CREATE TABLE configuration_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
  -- The assistant entry that made the suggestion.
  seq integer NOT NULL,
  call_key text NOT NULL UNIQUE,
  base_configuration_id uuid NOT NULL REFERENCES agent_configurations(id) ON DELETE CASCADE,
  changes jsonb NOT NULL,
  review jsonb,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (session_id, seq) REFERENCES session_entries(session_id, seq) ON DELETE CASCADE,
  CONSTRAINT configuration_proposals_review CHECK ((review IS NULL) = (reviewed_at IS NULL))
);
CREATE INDEX configuration_proposals_session_idx ON configuration_proposals (session_id, seq);

-- Earlier administrator chats become ended sessions, so every thread reads the same way. Nothing
-- here is queued: the next message opens a new session that starts from these.
CREATE TEMPORARY TABLE chat_turns ON COMMIT DROP AS
SELECT r.id, r.agent_id, r.actor, r.configuration_id, r.input, r.created_at,
  coalesce(r.finished_at, r.created_at) AS answered_at,
  main.decision ->> 'answer' AS answer,
  CASE WHEN jsonb_typeof(main.decision -> 'configChanges') = 'array'
    AND r.status = 'completed' THEN main.decision -> 'configChanges' ELSE '[]'::jsonb END AS changes,
  r.result -> 'configReview' AS review,
  row_number() OVER thread AS turn,
  first_value(r.id) OVER thread AS thread_id
FROM simulation_runs r
LEFT JOIN LATERAL (
  SELECT step -> 'decision' AS decision
  FROM jsonb_array_elements(
    CASE WHEN jsonb_typeof(r.result -> 'steps') = 'array' THEN r.result -> 'steps' ELSE '[]'::jsonb END
  ) step
  WHERE step ->> 'stage' = 'main' LIMIT 1
) main ON true
WHERE r.origin = 'admin_chat'
WINDOW thread AS (PARTITION BY r.agent_id, r.actor ORDER BY r.created_at, r.id);

INSERT INTO agent_sessions (
  id, agent_id, configuration_id, kind, simulated, status, objective, actor, next_seq,
  created_at, updated_at, ended_at
)
SELECT DISTINCT ON (thread_id) thread_id, agent_id, configuration_id, 'admin_chat', true, 'ended',
  '', actor, turn * 2 + 1,
  (SELECT min(first.created_at) FROM chat_turns first WHERE first.thread_id = last.thread_id),
  answered_at, answered_at
FROM chat_turns last ORDER BY thread_id, turn DESC;

INSERT INTO session_entries (session_id, seq, kind, message, created_at, configuration_id)
SELECT thread_id, turn * 2 - 1, 'events',
  jsonb_build_object('role', 'user', 'content', E'message from your administrator:\n' || input),
  created_at, configuration_id
FROM chat_turns
UNION ALL
SELECT thread_id, turn * 2, 'assistant',
  jsonb_build_object('role', 'assistant', 'content',
    jsonb_build_array(jsonb_build_object('type', 'text', 'text', answer))),
  answered_at, configuration_id
FROM chat_turns WHERE answer <> '';

INSERT INTO session_inbox (session_id, key, source, type, body, created_at, delivered_seq)
SELECT thread_id, 'run:' || id, 'administrator', 'message', input, created_at, turn * 2 - 1
FROM chat_turns;

INSERT INTO configuration_proposals (
  session_id, seq, call_key, base_configuration_id, changes, review, reviewed_at, created_at
)
SELECT thread_id, turn * 2, 'run:' || id, configuration_id, changes, nullif(review, 'null'::jsonb),
  CASE WHEN nullif(review, 'null'::jsonb) IS NOT NULL THEN answered_at END, answered_at
FROM chat_turns WHERE answer <> '' AND jsonb_array_length(changes) > 0;

-- A case is what happened, in order: one or more events.
ALTER TABLE evaluation_cases ADD COLUMN events jsonb;
ALTER TABLE evaluation_cases ADD COLUMN source_session_id uuid
  REFERENCES agent_sessions(id) ON DELETE SET NULL;
UPDATE evaluation_cases SET events = jsonb_build_array(jsonb_build_object(
  'source', 'external',
  'type', CASE source_kind WHEN 'channel' THEN coalesce(source_channel, 'channel') ELSE source_kind END || '.event',
  'body', CASE WHEN jsonb_array_length(recipients) > 0
    THEN 'With: ' || (SELECT string_agg(value, ', ') FROM jsonb_array_elements_text(recipients)) || E'\n\n'
    ELSE '' END || input
));
ALTER TABLE evaluation_cases ALTER COLUMN events SET NOT NULL;
ALTER TABLE evaluation_cases DROP COLUMN input;

ALTER TABLE evaluation_comparisons ADD COLUMN left_session_id uuid
  REFERENCES agent_sessions(id) ON DELETE SET NULL;
ALTER TABLE evaluation_comparisons ADD COLUMN right_session_id uuid
  REFERENCES agent_sessions(id) ON DELETE SET NULL;
CREATE INDEX evaluation_comparisons_open_idx ON evaluation_comparisons (created_at)
  WHERE status IN ('queued', 'running');
-- Unfinished comparisons, tries and chat replies belong to the runtime this release removes.
UPDATE evaluation_comparisons SET status = 'failed', finished_at = now(),
  error = 'Orbit was updated while this comparison was running. Start it again.'
WHERE status IN ('queued', 'running');
UPDATE jobs SET status = 'cancelled', finished_at = now(), updated_at = now()
WHERE status IN ('pending', 'claimed') AND (type = 'evaluation.replay' OR id IN (
  SELECT job_id FROM simulation_runs
  WHERE origin IN ('playground', 'admin_chat', 'replay') AND status IN ('queued', 'running')
));
UPDATE simulation_runs SET status = 'interrupted', finished_at = now(),
  defer_reason = 'Orbit was updated while this was running. Start it again.'
WHERE origin IN ('playground', 'admin_chat', 'replay') AND status IN ('queued', 'running');
