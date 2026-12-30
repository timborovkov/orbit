-- People no agent may contact, in the whole workspace. Keys are an email address, `x:<user id>`,
-- `x:@<handle>` or `reddit:@<name>`; the application resolves one form to the others.
CREATE TABLE do_not_contact (
  recipient text PRIMARY KEY CHECK (length(recipient) BETWEEN 3 AND 330 AND recipient = lower(recipient)),
  source text NOT NULL CHECK (source IN ('opt-out', 'admin')),
  evidence text NOT NULL CHECK (length(evidence) <= 500),
  actor text NOT NULL,
  -- The agent the person told to stop, when an opt-out came through one.
  agent_id uuid REFERENCES agents(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO do_not_contact (recipient, source, evidence, actor, agent_id)
SELECT DISTINCT ON (peer_id) 'x:' || peer_id, 'opt-out', 'X direct message ' || opted_out_event_id,
  'system:x-dm', agent_id
FROM x_dm_threads
WHERE opted_out_event_id IS NOT NULL
ORDER BY peer_id, last_message_at;

-- Resolve an X account between its id and its handle.
CREATE INDEX source_events_x_author ON source_events (author_id) WHERE provider = 'x';
CREATE INDEX source_events_x_username ON source_events (lower(author_username)) WHERE provider = 'x';
CREATE INDEX x_dm_threads_peer ON x_dm_threads (peer_id);

-- Whether the receiving server could verify the sender: 'pass', 'fail' or unknown.
ALTER TABLE email_messages ADD COLUMN sender_authentication text
  CHECK (sender_authentication IN ('pass', 'fail'));

-- A refreshed access token may carry less than its grant. Null means the grant's scope.
ALTER TABLE oauth_tokens ADD COLUMN scope text
  CONSTRAINT oauth_tokens_scope CHECK (scope IN ('read', 'operate', 'admin'));
