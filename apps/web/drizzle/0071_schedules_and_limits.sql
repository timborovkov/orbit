-- Reminders that an administrator or the agent sets. A due one goes to the agent's inbox and
-- starts nothing else. A one-off reminder is deleted once it is delivered.
CREATE TABLE agent_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  -- Whoever owns a schedule is the only one who changes it.
  owner text NOT NULL CONSTRAINT agent_schedules_owner CHECK (owner IN ('administrator', 'agent')),
  text text NOT NULL CONSTRAINT agent_schedules_text CHECK (char_length(text) BETWEEN 1 AND 4000),
  routine_id text,
  -- Null for a one-off reminder. Times of day are in the agent's time zone.
  cadence jsonb,
  next_at timestamptz NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX agent_schedules_agent_idx ON agent_schedules (agent_id, next_at);
CREATE INDEX agent_schedules_due_idx ON agent_schedules (next_at);

-- Routine modes become grants and approvals, their timers become reminders, and what must hold
-- becomes a limit. Every version is converted, so that activating an older one cannot bring back
-- an automatic send. No lifecycle changes here, and nothing starts.
CREATE TEMPORARY TABLE routine_conversion ON COMMIT DROP AS
WITH versions AS (
  SELECT
    c.id, c.agent_id, c.config,
    x.agent_id IS NOT NULL AS connected,
    -- Publishing permissions belonged to the account connected when they were saved.
    c.version >= coalesce(x.routine_min_version, 1) AS own_account,
    coalesce(x.post_automatic, false) AS post_automatic,
    x.post_interval_hours,
    coalesce(x.mentions_enabled, false) AS mentions_enabled,
    x.dm_enabled_at IS NOT NULL AND x.dm_reply_mode <> 'disabled' AS dm_enabled,
    coalesce(x.dm_reply_mode, 'disabled') AS dm_mode,
    coalesce(c.config #> '{routines,x.publication}', '{}') AS post,
    coalesce(c.config #> '{routines,x.public-replies}', '{}') AS reply,
    coalesce(c.config #> '{routines,x.discovery}', '{}') AS discovery,
    coalesce(c.config #> '{routines,x_dm.inbox}', '{}') AS dm,
    coalesce(c.config #> '{routines,email.inbox}', '{}') AS email,
    coalesce(c.config->>'xDiscoveryPaused', 'false') <> 'true' AND (
      jsonb_array_length(coalesce(c.config->'xSearchQuerySettings', '[]')) > 0
      OR jsonb_array_length(coalesce(c.config->'xSearchQueries', '[]')) > 0
      OR btrim(coalesce(c.config->>'xSearchQuery', '')) <> ''
    ) AS searching,
    coalesce(c.approval_settings->'approvalTools', a.approval_tools) ? 'x.reply' AS replies_reviewed,
    a.manual_x_reply_review AS manual_replies,
    c.id = coalesce(
      a.pinned_configuration_id,
      (SELECT latest.id FROM agent_configurations latest WHERE latest.agent_id = a.id
       ORDER BY latest.version DESC LIMIT 1)
    ) AS active
  FROM agent_configurations c
  JOIN agents a ON a.id = c.agent_id
  LEFT JOIN x_reply_credentials x ON x.agent_id = c.agent_id
), settings AS (
  SELECT *,
    coalesce(
      CASE WHEN own_account THEN post->>'mode' END,
      CASE WHEN post_automatic THEN 'automatic' ELSE 'approval' END
    ) AS post_mode,
    CASE WHEN own_account AND post ? 'intervalHours'
      THEN (post->>'intervalHours')::int ELSE post_interval_hours END AS post_hours,
    own_account AND coalesce(post->>'enabled' = 'true', false) AS post_explicit,
    own_account AND coalesce(post->>'enabled' = 'false' OR post->>'mode' = 'disabled', false)
      AS post_disabled,
    -- Without a setting of its own, a routine watched mentions when the connection did.
    NOT coalesce(CASE WHEN own_account THEN (reply->>'enabled')::boolean END, mentions_enabled)
      OR (own_account AND coalesce(reply->>'mode' = 'disabled', false)) AS reply_disabled,
    coalesce(email->>'enabled' = 'false' OR email->>'mode' = 'disabled', false) AS email_disabled,
    NOT coalesce(dm_enabled, false)
      OR coalesce(dm->>'enabled' = 'false' OR dm->>'mode' = 'disabled', false) AS dm_disabled,
    CASE WHEN own_account THEN post->'editorialPolicy' END AS policy
  FROM versions
)
SELECT
  id, agent_id, config, active, policy, post_hours, searching, own_account,
  post_disabled, reply_disabled, email_disabled, dm_disabled,
  coalesce(discovery->>'mode' = 'disabled', false) AS discovery_disabled,
  connected AND NOT post_disabled
    AND (post_hours IS NOT NULL OR (post_explicit AND policy IS NOT NULL)) AS post_timer,
  -- Whatever could not go out unapproved. A missing mode meant approval, except for replies on X.
  to_jsonb(array_remove(ARRAY[
    CASE WHEN email_disabled OR email->>'mode' IS DISTINCT FROM 'automatic'
      THEN 'email.send' END,
    CASE WHEN NOT connected OR post_disabled OR post_mode <> 'automatic'
      OR (post_hours IS NULL AND NOT post_explicit) THEN 'x.post' END,
    CASE WHEN dm_disabled OR dm_mode <> 'automatic'
      OR coalesce(dm->>'mode', 'automatic') <> 'automatic' THEN 'x_dm.reply' END,
    CASE WHEN reply_disabled OR reply->>'mode' = 'approval' OR manual_replies
      THEN 'x.reply' END,
    CASE WHEN NOT searching OR discovery->>'mode' IN ('approval', 'disabled')
      OR replies_reviewed OR manual_replies THEN 'x.engage' END
  ], NULL)) AS approvals,
  greatest(
    (reply->>'delaySeconds')::int, (dm->>'delaySeconds')::int, (email->>'delaySeconds')::int
  ) AS delay_seconds
FROM settings;

UPDATE agent_configurations c SET
  approval_settings = coalesce(c.approval_settings, jsonb_build_object(
      'approvalTools', a.approval_tools,
      'approvalExpiresAfterHours', a.approval_expires_after_hours,
      'approvalOnReject', a.approval_on_reject,
      'approvalSpendCents', a.approval_spend_cents
    )) || jsonb_build_object('approvalTools', (
      SELECT coalesce(jsonb_agg(DISTINCT tool), '[]') FROM jsonb_array_elements_text(
        coalesce(c.approval_settings->'approvalTools', a.approval_tools) || r.approvals
      ) AS tool
    )),
  config = c.config
    || CASE WHEN jsonb_typeof(c.config->'routines') IS DISTINCT FROM 'object' THEN '{}'
       ELSE jsonb_build_object('routines', (
         SELECT coalesce(jsonb_object_agg(key,
           (value - 'mode' - 'delaySeconds' - 'intervalHours')
           || CASE WHEN jsonb_typeof(value->'editorialPolicy') = 'object'
              THEN jsonb_build_object('editorialPolicy', (value->'editorialPolicy')
                - 'timezone' - 'quiet' - 'dailyLimit' - 'spacingHours')
              ELSE '{}' END
           -- Its messages were not read, and still are not.
           || CASE WHEN key = 'x.public-replies' AND (
                (r.own_account AND value->>'mode' = 'disabled')
                OR NOT (a.enabled_tools ? 'x.reply' OR a.manual_x_reply_review)
              ) THEN '{"enabled": false}'::jsonb ELSE '{}' END
         ), '{}') FROM jsonb_each(c.config->'routines')
       )) END
    || CASE WHEN r.policy->>'timezone' IS NULL THEN '{}'
       ELSE jsonb_build_object('timeZone', r.policy->>'timezone') END
    || CASE WHEN r.delay_seconds IS NULL AND r.policy IS NULL THEN '{}'
       ELSE jsonb_build_object('limits', jsonb_strip_nulls(jsonb_build_object(
         'responseDelaySeconds', coalesce(r.delay_seconds, 60),
         'quietHours', r.policy->'quiet',
         'maxPostsPerDay', r.policy->'dailyLimit',
         'postSpacingHours', r.policy->'spacingHours'
       ))) END
FROM routine_conversion r JOIN agents a ON a.id = r.agent_id
WHERE r.id = c.id;

-- An exclusion could name the kind of work a run did. The mission does every kind, so an excluded
-- action is not granted any more. One that was excluded only from some other work waits for
-- approval instead, because nothing tells that work apart now.
CREATE TEMPORARY TABLE exclusion_conversion ON COMMIT DROP AS
WITH rules AS (
  SELECT a.id AS agent_id, rule, rule->>'tool' AS tool, rule->>'flow' AS flow, (
      (NOT rule ? 'channel' OR rule->>'channel' = split_part(rule->>'tool', '.', 1))
      AND (NOT rule ? 'flow' OR (rule->>'tool', rule->>'flow') IN (
        ('x.post', 'publication'), ('x.reply', 'replies'), ('x.reply', 'discovery'),
        ('x_dm.reply', 'replies'), ('email.send', 'replies'), ('email.introduction', 'introductions')
      ))
    ) AS whole
  FROM agents a CROSS JOIN LATERAL jsonb_array_elements(a.tool_exceptions) AS rule
  WHERE rule->>'tool' ~ '^(x\.(post|reply|follow|unfollow)$|x_dm\.reply$|email\.|browser\.submit$|treg\.write\.)'
    AND rule->>'stage' IS DISTINCT FROM 'evaluator'
    AND coalesce(rule->>'flow', '') NOT IN ('admin_chat', 'playground', 'replay')
    AND coalesce(rule->>'channel', '') NOT IN ('admin_chat', 'playground', 'replay')
), permissions AS (
  -- A reply that joins a conversation uninvited has its own permission from here on.
  SELECT agent_id, rule, whole, tool FROM rules
  WHERE tool <> 'x.reply' OR flow IS DISTINCT FROM 'discovery'
  UNION ALL
  SELECT agent_id, rule, whole, 'x.engage' FROM rules
  WHERE tool = 'x.reply' AND flow IS DISTINCT FROM 'replies'
)
SELECT agent_id,
  coalesce(array_agg(tool) FILTER (WHERE whole), '{}') AS revoked,
  coalesce(jsonb_agg(DISTINCT tool) FILTER (WHERE NOT whole), '[]') AS approvals,
  array_agg(rule) AS rules
FROM permissions GROUP BY agent_id;

UPDATE agent_configurations c SET approval_settings = c.approval_settings
  || jsonb_build_object('approvalTools', (
    SELECT coalesce(jsonb_agg(DISTINCT tool), '[]')
    FROM jsonb_array_elements_text(c.approval_settings->'approvalTools' || e.approvals) AS tool))
FROM exclusion_conversion e WHERE e.agent_id = c.agent_id AND e.approvals <> '[]';

-- Reading what people reply used to need the permission to answer. Reads on X cost money, so nobody
-- starts reading because of this change.
UPDATE x_reply_credentials x SET mentions_enabled = false FROM agents a
WHERE a.id = x.agent_id AND x.mentions_enabled
  AND NOT (a.enabled_tools ? 'x.reply' OR a.manual_x_reply_review);

UPDATE agents a SET
  approval_tools = (
    SELECT coalesce(jsonb_agg(DISTINCT tool), '[]') FROM jsonb_array_elements_text(
      a.approval_tools || coalesce(e.approvals, '[]')
      || coalesce(r.approvals, '["email.send", "x.post", "x_dm.reply", "x.reply", "x.engage"]')
    ) AS tool
  ),
  enabled_tools = (a.enabled_tools
      - 'commitments.schedule_follow_up' - 'commitments.wait_for_reply' - 'email.send'
      || CASE WHEN a.enabled_tools ? 'x.reply' AND NOT coalesce(r.discovery_disabled, false)
          AND (coalesce(r.searching, false) OR a.enabled_tools ? 'social.feed')
        THEN '["x.engage"]'::jsonb ELSE '[]' END
      -- Answering email came with the mailbox, unless the agent's list named other tools of
      -- Orbit's own and not this one.
      || CASE WHEN NOT coalesce(r.email_disabled, false) AND (a.enabled_tools ? 'email.send'
          OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(a.enabled_tools) AS tool WHERE tool
            !~ '^(x|x_dm|browser|web|social|knowledge|people|commitments|treg)\.|^email\.introduction$'))
        THEN '["email.send"]'::jsonb ELSE '[]' END)
    - CASE WHEN r.post_disabled THEN ARRAY['x.post'] ELSE '{}' END
    - CASE WHEN coalesce(r.dm_disabled, true) THEN ARRAY['x_dm.reply'] ELSE '{}' END
    - CASE WHEN coalesce(r.reply_disabled, true) THEN ARRAY['x.reply'] ELSE '{}' END
    -- Following did nothing while its routine was off.
    - CASE WHEN coalesce(r.config #>> '{routines,x.following,enabled}', 'false') <> 'true'
      THEN ARRAY['x.follow', 'x.unfollow'] ELSE '{}' END
    - coalesce(e.revoked, '{}'),
  tool_exceptions = (
    SELECT coalesce(jsonb_agg(rule), '[]') FROM jsonb_array_elements(a.tool_exceptions) AS rule
    WHERE rule->>'tool' NOT LIKE 'commitments.%' AND rule <> ALL (coalesce(e.rules, '{}'))
  ),
  tool_access_revision = a.tool_access_revision + 1
FROM agents same
LEFT JOIN routine_conversion r ON r.agent_id = same.id AND r.active
LEFT JOIN exclusion_conversion e ON e.agent_id = same.id
WHERE same.id = a.id;

UPDATE controls SET approval_tools = approval_tools || '["x.engage"]'
  WHERE approval_tools ? 'x.reply' AND NOT approval_tools ? 'x.engage';

-- New agents start with what the workspace and the template name, so replying by email joins it.
CREATE FUNCTION pg_temp.session_defaults(defaults jsonb) RETURNS jsonb LANGUAGE sql AS $$
  SELECT defaults || jsonb_object_agg(key, CASE
    WHEN key IN ('exceptions', 'removeExceptions') THEN (
      SELECT coalesce(jsonb_agg(rule), '[]') FROM jsonb_array_elements(value) AS rule
      WHERE rule->>'tool' NOT LIKE 'commitments.%')
    ELSE value - 'commitments.schedule_follow_up' - 'commitments.wait_for_reply'
      || CASE WHEN value ? 'x.reply' THEN '["x.engage"]'::jsonb ELSE '[]' END
  END) FROM jsonb_each(defaults)
$$;
UPDATE controls SET tool_defaults = pg_temp.session_defaults(tool_defaults);
UPDATE controls SET tool_defaults = jsonb_set(tool_defaults, '{grant}',
  (tool_defaults->'grant') - 'email.send' || '["email.send"]');
UPDATE templates SET tool_defaults = pg_temp.session_defaults(tool_defaults);

-- The publishing timer becomes a reminder that keeps its next due time.
INSERT INTO agent_schedules (agent_id, owner, routine_id, text, cadence, next_at, created_by)
SELECT r.agent_id, 'administrator', 'x.publication',
  'Consider publishing one useful post on X that advances your mission. Skip it when you have nothing worth saying.',
  jsonb_build_object('every', 'hours', 'hours', timer.hours),
  coalesce(job.available_at, now() + make_interval(hours => timer.hours)),
  'system:cutover'
FROM routine_conversion r
JOIN agents a ON a.id = r.agent_id AND a.enabled_tools ? 'x.post'
JOIN x_reply_credentials x ON x.agent_id = r.agent_id
CROSS JOIN LATERAL (SELECT coalesce(r.post_hours, least(168, greatest(
  1,
  ceil((r.policy->>'spacingHours')::numeric),
  round(336 / greatest(2,
    (r.policy->>'weeklyMinimum')::numeric + (r.policy->>'weeklyMaximum')::numeric))
)))::int AS hours) timer
LEFT JOIN LATERAL (SELECT available_at FROM jobs
  WHERE status = 'pending' AND idempotency_key =
    'x.publication.opportunity:' || r.agent_id || ':' || x.connection_id
  LIMIT 1) job ON true
WHERE r.active AND r.post_timer;

INSERT INTO agent_schedules (agent_id, owner, routine_id, text, next_at, created_by)
SELECT a.id, 'agent', 'x.publication', 'You planned to consider publishing a post on X now.',
  j.available_at, 'agent'
FROM jobs j JOIN agents a ON a.id::text = j.payload->>'agentId'
WHERE j.type = 'x.publication.opportunity' AND j.status IN ('pending', 'claimed')
  AND j.payload->>'oneOff' = 'true';

-- An open follow-up becomes a one-off reminder of whoever made it.
INSERT INTO agent_schedules (agent_id, owner, text, next_at, created_by, created_at)
SELECT agent_id, CASE source WHEN 'agent' THEN 'agent' ELSE 'administrator' END,
  left(concat_ws(E'\n',
    'Follow up: ' || subject,
    nullif(btrim(note), ''),
    CASE WHEN wait_for_event = 'reply'
      THEN 'You were waiting for a reply here. If one has arrived since, this may be settled.' END,
    'Conversation: channel ' || channel || ', conversation ' || conversation_id
      || coalesce(', account ' || account_id, '')
      || coalesce(', message ' || anchor_id::text, '')
      || '. You noted this on ' || to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') || '.'
  ), 4000),
  due_at, created_by, created_at
FROM follow_ups WHERE status IN ('scheduled', 'running');

UPDATE jobs SET status = 'cancelled', finished_at = now(), claimed_by = NULL,
  claim_expires_at = NULL, updated_at = now()
WHERE type IN ('followup.execute', 'x.publication.opportunity') AND status IN ('pending', 'claimed');

UPDATE follow_ups SET status = 'cancelled', outcome_kind = 'cancelled',
  outcome = 'Moved to the agent''s schedules.', cancel_reason = 'Moved to the agent''s schedules.',
  cancelled_by = 'system:cutover', cancelled_at = now(), finished_at = now(), updated_at = now()
WHERE status IN ('scheduled', 'running');
