-- Quotes of an agent's own posts are found with a search that keeps its place, like replies to them.
ALTER TABLE x_reply_credentials
  ADD COLUMN quotes_since_id text,
  ADD COLUMN quotes_until_id text,
  ADD COLUMN quotes_high_water_id text,
  ADD COLUMN quotes_poll_result text,
  ADD COLUMN quotes_polled_at timestamptz,
  DROP COLUMN engagement_access;

-- An approval that expired was nobody's decision, so it no longer keeps its target.
UPDATE x_dm_messages SET intent_id=NULL, draft=NULL, status='Waiting for the agent'
WHERE intent_id IN (SELECT id FROM action_intents WHERE review_status='rejected' AND review_note='expired');
UPDATE action_intents SET idempotency_key='unsent:' || id
WHERE review_status='rejected' AND review_note='expired'
  AND action_type NOT IN ('people.introduction.review','email.introduction');
