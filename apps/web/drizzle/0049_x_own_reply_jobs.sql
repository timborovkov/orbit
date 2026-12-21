INSERT INTO jobs (type, payload, idempotency_key, max_attempts)
SELECT
  'x.own-replies.poll',
  jsonb_build_object('agentId', credential.agent_id, 'connectionId', credential.connection_id),
  'x.own-replies.poll:' || credential.agent_id || ':' || credential.connection_id,
  20
FROM x_reply_credentials AS credential
JOIN agents AS agent ON agent.id = credential.agent_id
LEFT JOIN LATERAL (
  SELECT config -> 'routines' -> 'x.public-replies' AS setting
  FROM agent_configurations
  WHERE agent_id = credential.agent_id
  ORDER BY version DESC
  LIMIT 1
) AS routine ON true
WHERE agent.lifecycle IN ('shadow', 'live')
  AND credential.revoked_at IS NULL
  AND coalesce(routine.setting ->> 'enabled', credential.mentions_enabled::text) = 'true'
  AND coalesce(routine.setting ->> 'mode', 'automatic') <> 'disabled'
ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING;
