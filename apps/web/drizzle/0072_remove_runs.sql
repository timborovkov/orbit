-- Agents work in sessions only. What runs left open is closed here, and their history stays.

-- A post that addressed an agent and that nobody has answered goes to its inbox with the next
-- check of the account: one whose run did not finish, and one whose queued intake was cancelled by
-- this release.
DROP TRIGGER channel_intake_job_ended ON jobs;
DROP FUNCTION record_channel_intake_failure();
UPDATE source_events e SET admission_status = 'pending', admission_reason = NULL
FROM simulation_runs r
WHERE r.id = e.run_id AND r.status IN ('queued', 'running') AND e.provider = 'x'
  AND e.payload->>'kind' IN ('mention', 'own-post-reply', 'own-post-quote')
  AND NOT EXISTS (
    SELECT 1 FROM action_intents i WHERE i.run_id = r.id AND i.action_type = 'x.reply'
      AND i.decision IN ('allow', 'needs-approval')
  );
UPDATE source_events e SET admission_status = 'pending', admission_reason = NULL
FROM jobs j
WHERE j.type = 'channel.event' AND e.id::text = j.payload->>'sourceId' AND e.run_id IS NULL
  AND e.provider = 'x' AND e.payload->>'kind' IN ('mention', 'own-post-reply', 'own-post-quote')
  AND (j.status IN ('pending', 'claimed') OR (j.status = 'cancelled' AND j.finished_at = now()));

-- A reply that a newer message had made outdated was held back when it was due.
UPDATE jobs SET status = 'cancelled', finished_at = now(), claimed_by = NULL,
  claim_expires_at = NULL, updated_at = now()
FROM outbound_actions o
JOIN action_intents i ON i.id = o.intent_id
JOIN routine_responses s ON s.agent_id = i.agent_id
  AND s.source_id::text = i.payload->>'routineResponseId' AND s.superseded_at IS NOT NULL
WHERE jobs.id = o.job_id AND o.status = 'queued' AND jobs.status IN ('pending', 'claimed');
UPDATE outbound_actions o SET status = 'blocked', completed_at = now(), updated_at = now(),
  reason = 'A newer message superseded this response.'
FROM action_intents i
JOIN routine_responses s ON s.agent_id = i.agent_id
  AND s.source_id::text = i.payload->>'routineResponseId' AND s.superseded_at IS NOT NULL
WHERE i.id = o.intent_id AND o.status = 'queued';
-- Only the scheduling of replies by runs. The messages, drafts and deliveries are kept elsewhere.
DROP TABLE routine_responses;

-- Proposals that wait for an administrator stay open. Deciding one no longer continues its run.
UPDATE jobs SET status = 'cancelled', finished_at = now(), claimed_by = NULL,
  claim_expires_at = NULL, updated_at = now()
WHERE status IN ('pending', 'claimed') AND (
  type IN ('simulation.run', 'email.draft', 'channel.event', 'x_dm.evaluate', 'evaluation.replay')
  OR id IN (
    SELECT job_id FROM simulation_runs WHERE status IN ('queued', 'running', 'awaiting_approval')
  )
);
UPDATE simulation_runs SET status = 'interrupted', finished_at = now(),
  defer_reason = CASE status
    WHEN 'awaiting_approval' THEN 'Orbit was updated. Its proposals can still be decided under Approvals.'
    ELSE 'Orbit was updated while this was running.' END
WHERE status IN ('queued', 'running', 'awaiting_approval');

-- Rules that blocked a tool only during some kind of run go with those runs. A tool that was
-- blocked in everything the agent does is not granted any more.
CREATE FUNCTION pg_temp.blocked_tools(rules jsonb) RETURNS text[] LANGUAGE sql AS $$
  SELECT coalesce(array_agg(tool), '{}') FROM (
    SELECT rule->>'tool' AS tool FROM jsonb_array_elements(rules) AS rule
    WHERE coalesce(rule->>'stage', 'main') = 'main' AND (
      coalesce(rule->>'flow', 'replies') = 'replies'
      -- An introduction was a kind of work of its own.
      OR (rule->>'tool' = 'people.introduce' AND rule->>'flow' = 'introductions'))
    GROUP BY rule->>'tool'
    HAVING bool_or(NOT rule ? 'channel')
      OR count(DISTINCT rule->>'channel') FILTER (WHERE rule->>'channel' IN ('email', 'x', 'x_dm')) = 3
  ) everywhere
$$;

CREATE TEMPORARY TABLE blocked ON COMMIT DROP AS
SELECT id AS agent_id, pg_temp.blocked_tools(tool_exceptions) AS tools FROM agents
WHERE tool_exceptions <> '[]';

INSERT INTO audit (actor, action)
SELECT 'system:cutover', 'Removed blocked tools for agent ' || a.id || ': ' || a.tool_exceptions
  || '. No longer granted: ' || coalesce(nullif(array_to_string(b.tools, ', '), ''), 'none')
FROM blocked b JOIN agents a ON a.id = b.agent_id;

UPDATE agents a SET enabled_tools = a.enabled_tools - b.tools,
  tool_access_revision = a.tool_access_revision + 1
FROM blocked b WHERE b.agent_id = a.id;
UPDATE agent_mcp_connections g SET tool_names = ARRAY(
  SELECT name FROM unnest(g.tool_names) WITH ORDINALITY AS granted(name, position)
  WHERE 'mcp:' || c.name || ':' || granted.name <> ALL (b.tools) ORDER BY position
)
FROM blocked b, mcp_connections c
WHERE b.agent_id = g.agent_id AND c.id = g.connection_id AND b.tools <> '{}';
DELETE FROM agent_skills g USING blocked b, skills s
WHERE b.agent_id = g.agent_id AND s.id = g.skill_id
  AND ('skill:' || s.name = ANY (b.tools) OR 'load_skill' = ANY (b.tools));
-- Naming who receives introductions grants them as well.
DELETE FROM agent_introduction_recipients g USING blocked b
WHERE b.agent_id = g.agent_id AND 'people.introduce' = ANY (b.tools);

-- New agents: 0071 left rules about actions in the defaults. They could name any kind of work, so
-- each of them takes the grant away. An administrator can grant the tool again.
CREATE FUNCTION pg_temp.blocked_defaults(rules jsonb) RETURNS text[] LANGUAGE sql AS $$
  SELECT pg_temp.blocked_tools(rules) || coalesce(array_agg(tool), '{}') FROM (
    SELECT rule->>'tool' AS tool, rule FROM jsonb_array_elements(rules) AS rule
    WHERE rule->>'tool' <> 'x.reply' OR rule->>'flow' IS DISTINCT FROM 'discovery'
    UNION ALL
    SELECT 'x.engage', rule FROM jsonb_array_elements(rules) AS rule
    WHERE rule->>'tool' = 'x.reply' AND rule->>'flow' IS DISTINCT FROM 'replies'
  ) actions
  WHERE tool ~ '^(x\.(post|reply|engage|follow|unfollow)$|x_dm\.reply$|email\.|browser\.submit$|treg\.write\.)'
    AND rule->>'stage' IS DISTINCT FROM 'evaluator'
    AND coalesce(rule->>'flow', '') NOT IN ('admin_chat', 'playground', 'replay')
    AND coalesce(rule->>'channel', '') NOT IN ('admin_chat', 'playground', 'replay')
$$;
CREATE FUNCTION pg_temp.without(grants jsonb, tools text[]) RETURNS jsonb LANGUAGE sql AS $$
  SELECT coalesce(jsonb_agg(tool ORDER BY position), '[]')
  FROM jsonb_array_elements_text(grants) WITH ORDINALITY AS granted(tool, position)
  WHERE tool <> ALL (tools) AND NOT (tool LIKE 'skill:%' AND 'load_skill' = ANY (tools))
$$;
-- A template added to the workspace's rules and could lift some of them.
CREATE TEMPORARY TABLE template_rules ON COMMIT DROP AS
SELECT t.id, w.tool_defaults->'grant' AS workspace_grant,
  pg_temp.blocked_defaults(coalesce(w.tool_defaults->'exceptions', '[]')) AS workspace_tools,
  pg_temp.blocked_defaults(coalesce(t.tool_defaults->'exceptions', '[]') || (
    SELECT coalesce(jsonb_agg(rule), '[]')
    FROM jsonb_array_elements(coalesce(w.tool_defaults->'exceptions', '[]')) AS rule
    WHERE NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(coalesce(t.tool_defaults->'removeExceptions', '[]')) AS lifted
      WHERE lifted = rule)
  )) AS tools
FROM templates t CROSS JOIN controls w;
UPDATE templates t SET tool_defaults = jsonb_build_object(
  'grant', pg_temp.without(t.tool_defaults->'grant', r.tools) || (
    -- The workspace loses this grant below, and this template had lifted the rule.
    SELECT coalesce(jsonb_agg(tool), '[]') FROM jsonb_array_elements_text(r.workspace_grant) AS tool
    WHERE NOT pg_temp.without(r.workspace_grant, r.workspace_tools) ? tool
      AND pg_temp.without(r.workspace_grant, r.tools) ? tool
      AND NOT t.tool_defaults->'remove' ? tool AND NOT t.tool_defaults->'grant' ? tool),
  'remove', t.tool_defaults->'remove' || (
    SELECT coalesce(jsonb_agg(tool), '[]')
    FROM jsonb_array_elements_text(pg_temp.without(r.workspace_grant, r.workspace_tools)) AS tool
    WHERE NOT pg_temp.without(r.workspace_grant, r.tools) ? tool
      AND NOT t.tool_defaults->'remove' ? tool)
), revision = revision + 1
FROM template_rules r WHERE r.id = t.id;
UPDATE controls SET tool_defaults = jsonb_build_object(
  'grant', pg_temp.without(tool_defaults->'grant',
    pg_temp.blocked_defaults(coalesce(tool_defaults->'exceptions', '[]'))),
  'remove', tool_defaults->'remove'
), tool_defaults_revision = tool_defaults_revision + 1;
ALTER TABLE templates ALTER COLUMN tool_defaults SET DEFAULT '{"grant": [], "remove": []}';
ALTER TABLE controls ALTER COLUMN tool_defaults SET DEFAULT '{"grant": [], "remove": []}';
ALTER TABLE agents DROP COLUMN tool_exceptions;

-- A refusal reaches the agent's inbox. There is no run left for it to end.
UPDATE agent_configurations SET approval_settings = approval_settings - 'approvalOnReject'
WHERE approval_settings ? 'approvalOnReject';
ALTER TABLE agents DROP COLUMN approval_on_reject;

-- The model that screened for runs now does the reading an agent delegates. Channels no longer
-- choose a model of their own.
CREATE FUNCTION pg_temp.session_models(config jsonb) RETURNS jsonb LANGUAGE sql AS $$
  SELECT CASE
    WHEN config ? 'models' OR config ? 'mainModel' THEN
      config - 'mainModel' - 'evaluatorModel' || jsonb_build_object('models', jsonb_build_object(
        'defaults', coalesce(config #> '{models,defaults}', '{}') - 'evaluator' || jsonb_build_object(
          'main', main, 'reading', coalesce(config #> '{models,defaults,evaluator}',
            CASE WHEN config ? 'evaluatorModel'
              THEN jsonb_build_object('modelId', config->'evaluatorModel') END, main))))
    ELSE config END
  FROM (SELECT coalesce(config #> '{models,defaults,main}',
    jsonb_build_object('modelId', config->'mainModel')) AS main) model
$$;
UPDATE agent_configurations SET config = pg_temp.session_models(config);
UPDATE templates SET config = pg_temp.session_models(config);
-- A suggestion with a setting that no longer exists could not be shown or applied at all.
UPDATE configuration_proposals SET changes = (
  SELECT coalesce(jsonb_agg(CASE WHEN change->>'field' = 'evaluatorModel'
    THEN change || '{"field": "readingModel"}' ELSE change END ORDER BY position), '[]')
  FROM jsonb_array_elements(changes) WITH ORDINALITY AS suggested(change, position)
  WHERE change->>'field' NOT IN ('xDiscoveryMaxPostsPerPoll', 'xDiscoveryFilters')
) WHERE changes @> '[{"field": "evaluatorModel"}]'
  OR changes @> '[{"field": "xDiscoveryMaxPostsPerPoll"}]'
  OR changes @> '[{"field": "xDiscoveryFilters"}]';

UPDATE agents SET budgets = budgets - 'maxConcurrentRuns' - 'maxToolStepsPerRun' - 'runDeadlineSeconds';
ALTER TABLE agents ALTER COLUMN budgets SET DEFAULT '{
  "dailySpendCents": 500, "monthlySpendCents": 5000, "dailyRequests": 10000,
  "monthlyRequests": 30000, "dailyOutboundActions": 50, "monthlyOutboundActions": 1000,
  "dailyXReads": 1000}';
ALTER TABLE agents DROP COLUMN discovery_model_retry_at;
ALTER TABLE evaluation_comparisons DROP COLUMN x_reply_feedback_snapshot;
ALTER TABLE action_intents DROP COLUMN tool_stage;
ALTER TABLE simulation_runs DROP COLUMN execution_token;
