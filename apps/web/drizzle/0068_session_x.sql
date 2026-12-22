-- Sessions propose replies for an administrator to post by hand, as runs did.
ALTER TABLE x_reply_reviews ALTER COLUMN run_id DROP NOT NULL,
  ADD COLUMN session_id uuid REFERENCES agent_sessions(id) ON DELETE SET NULL;

-- A direct message that was waiting for its evaluation goes to the agent's inbox with the next
-- check, also when a draft was saved but not yet decided on. One whose evaluation had already failed
-- or been cancelled stays unanswered.
UPDATE x_dm_messages m SET status = CASE WHEN EXISTS (
    SELECT 1 FROM jobs j WHERE j.idempotency_key = 'x_dm.evaluate:' || m.id
      AND j.status IN ('pending', 'claimed')
  ) THEN 'received' ELSE 'History' END
WHERE m.status IN ('Queued for evaluation', 'Evaluating', 'Evaluated') AND m.intent_id IS NULL;

-- Nothing searches, scores or reviews on a timer any more: the agent does it when it wants to.
UPDATE jobs SET status = 'cancelled', finished_at = now(), claimed_by = NULL,
  claim_expires_at = NULL, updated_at = now()
WHERE status IN ('pending', 'claimed') AND (
  type IN ('x.discovery.poll', 'x.engagement.read', 'x.followers.discover', 'x_dm.evaluate')
  -- Recorded posts that still wait reach the agent's inbox with the next check of its account.
  OR (type = 'channel.event' AND EXISTS (
    SELECT 1 FROM source_events e WHERE e.id::text = jobs.payload->>'sourceId' AND e.provider = 'x'
  ))
);

-- The daily following review leaves only the copy of the following list that limits rely on.
INSERT INTO jobs (type, payload, idempotency_key, available_at, max_attempts)
SELECT DISTINCT ON (c.agent_id) 'x.following.sync',
  jsonb_build_object('agentId', c.agent_id, 'connectionId', c.connection_id),
  'x.following.sync:' || c.agent_id || ':' || c.connection_id, j.available_at, 20
FROM jobs j JOIN x_reply_credentials c ON c.agent_id::text = j.payload->>'agentId'
WHERE j.type = 'x.following.review' AND j.status IN ('pending', 'claimed')
  AND c.oauth_scopes @> ARRAY['follows.read', 'follows.write']
ORDER BY c.agent_id, j.available_at;
UPDATE jobs SET status = 'cancelled', finished_at = now(), claimed_by = NULL,
  claim_expires_at = NULL, updated_at = now()
WHERE type = 'x.following.review' AND status IN ('pending', 'claimed');
