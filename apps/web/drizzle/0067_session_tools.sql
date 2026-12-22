-- Work that belonged to a run can now belong to a session. Records of earlier runs stay as they are.
ALTER TABLE web_crawls
  ALTER COLUMN run_id DROP NOT NULL,
  ADD COLUMN session_id uuid REFERENCES agent_sessions(id) ON DELETE CASCADE,
  ADD CONSTRAINT web_crawls_owner CHECK (num_nonnulls(run_id, session_id) = 1);
CREATE INDEX web_crawls_session_idx ON web_crawls (session_id) WHERE session_id IS NOT NULL;

ALTER TABLE web_citations
  ALTER COLUMN run_id DROP NOT NULL,
  ADD COLUMN session_id uuid REFERENCES agent_sessions(id) ON DELETE CASCADE,
  ADD CONSTRAINT web_citations_owner CHECK (num_nonnulls(run_id, session_id) = 1);
CREATE INDEX web_citations_session_idx ON web_citations (session_id) WHERE session_id IS NOT NULL;

ALTER TABLE introduction_proposals
  ALTER COLUMN run_id DROP NOT NULL,
  ADD COLUMN session_id uuid REFERENCES agent_sessions(id) ON DELETE CASCADE,
  ADD CONSTRAINT introduction_proposals_owner CHECK (num_nonnulls(run_id, session_id) = 1);
CREATE INDEX introduction_proposals_session_idx ON introduction_proposals (session_id)
  WHERE session_id IS NOT NULL;

ALTER TABLE agent_memories
  ALTER COLUMN run_id DROP NOT NULL,
  ADD COLUMN session_id uuid REFERENCES agent_sessions(id) ON DELETE CASCADE,
  ADD CONSTRAINT agent_memories_owner CHECK (num_nonnulls(run_id, session_id) = 1);
CREATE INDEX agent_memories_session_idx ON agent_memories (session_id) WHERE session_id IS NOT NULL;
CREATE INDEX agent_memories_source_idx ON agent_memories (agent_id, source_kind, source_id);

ALTER TABLE agent_memory_evidence_revisions
  ALTER COLUMN run_id DROP NOT NULL,
  ADD COLUMN session_id uuid REFERENCES agent_sessions(id) ON DELETE CASCADE,
  ADD CONSTRAINT agent_memory_evidence_revisions_owner CHECK (num_nonnulls(run_id, session_id) = 1);
CREATE INDEX agent_memory_evidence_revisions_session_idx ON agent_memory_evidence_revisions (session_id)
  WHERE session_id IS NOT NULL;

-- The memories an evaluation may read, fixed when it starts. Null means the agent's live memory.
ALTER TABLE agent_sessions ADD COLUMN memory_snapshot jsonb;

DROP VIEW person_memory_evidence, memory_evidence, run_memory_evidence, agent_memory_evidence_versions;

-- Every message and post a memory can rest on, whether or not a run handled it.
CREATE VIEW message_evidence AS
  SELECT 'email'::text AS source_kind, id AS source_id, agent_id, run_id, received_at AS source_at,
    subject AS title, sender AS author, body, 'Original inbound message'::text AS label,
    '/agents/' || agent_id || '?tab=email&emailThread=' || thread_id || '&emailMessage=' || id
      || '#message-' || id AS href,
    'Open email thread'::text AS link_label, 'email'::text AS channel, person_identity_id,
    received_at AS observed_at
  FROM email_messages WHERE body <> ''
  UNION ALL
  SELECT 'event', id, agent_id, run_id, coalesce(provider_created_at, ingested_at), NULL,
    coalesce(nullif('@' || author_username, '@'), author_name), text, 'Original channel event',
    '/agents/' || agent_id || coalesce('?run=' || run_id || '#run-' || run_id, ''),
    CASE WHEN run_id IS NULL THEN 'Open agent' ELSE 'View originating run' END, provider,
    person_identity_id, ingested_at
  FROM source_events WHERE text <> '';

-- What runs were given to work on.
CREATE VIEW run_memory_evidence AS SELECT * FROM message_evidence WHERE run_id IS NOT NULL;

CREATE VIEW memory_evidence AS
  SELECT * FROM message_evidence
  UNION ALL
  SELECT 'outcome', delivery.id, delivery.agent_id, intent.run_id, delivery.completed_at,
    delivery.action_type, NULL, 'Provider accepted (' || delivery.action_type || ').', 'Recorded send',
    source.href, source.link_label, source.channel, source.person_identity_id, delivery.completed_at
  FROM outbound_actions delivery
  JOIN action_intents intent ON intent.id = delivery.intent_id AND intent.agent_id = delivery.agent_id
  JOIN simulation_runs run ON run.id = intent.run_id AND run.agent_id = intent.agent_id
  JOIN run_memory_evidence source ON source.agent_id = run.agent_id AND source.run_id = run.id
  WHERE delivery.status = 'sent' AND delivery.provider_message_id IS NOT NULL
    AND delivery.completed_at IS NOT NULL AND run.origin IN ('email', 'discovery', 'channel')
    AND (SELECT count(*) FROM run_memory_evidence evidence
      WHERE evidence.agent_id = run.agent_id AND evidence.run_id = run.id) = 1
  UNION ALL
  SELECT 'outcome', delivery.id, delivery.agent_id, NULL, delivery.completed_at, delivery.action_type,
    NULL, 'Provider accepted (' || delivery.action_type || ').', 'Recorded send',
    '/agents/' || delivery.agent_id, 'Open agent', coalesce(delivery.provider, 'session'),
    message.person_identity_id, delivery.completed_at
  FROM outbound_actions delivery
  JOIN action_intents intent ON intent.id = delivery.intent_id AND intent.agent_id = delivery.agent_id
  JOIN agent_sessions session ON session.id = intent.session_id AND NOT session.simulated
  LEFT JOIN email_messages message ON message.id = delivery.email_message_id
  WHERE delivery.status = 'sent' AND delivery.provider_message_id IS NOT NULL
    AND delivery.completed_at IS NOT NULL
  UNION ALL
  -- What the agent concluded itself, with no single message behind it.
  SELECT 'session', id, agent_id, NULL, created_at, NULL, NULL,
    'The agent saved this from its own work. No single message is its source.', 'Agent’s own note',
    '/agents/' || agent_id, 'Open agent', 'session', NULL, created_at
  FROM agent_sessions WHERE NOT simulated;

CREATE VIEW person_memory_evidence AS
  SELECT memory.id AS memory_id, memory.agent_id, identity.person_id
  FROM agent_memories memory
  JOIN message_evidence evidence ON evidence.agent_id = memory.agent_id
    AND evidence.source_kind = memory.source_kind AND evidence.source_id = memory.source_id
  JOIN person_identities identity ON identity.id = evidence.person_identity_id
  WHERE memory.subject_kind = 'person';

CREATE VIEW agent_memory_evidence_versions AS
  SELECT agent_id, id, revision, subject, topic, quote, source_at, corrected_by, run_id, session_id,
    source_kind, source_id
  FROM agent_memories
  UNION ALL
  SELECT agent_id, id, revision, subject, topic, quote, source_at, corrected_by, run_id, session_id,
    source_kind, source_id
  FROM agent_memory_evidence_revisions;

CREATE OR REPLACE FUNCTION archive_memory_evidence_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO agent_memory_evidence_revisions
    (agent_id, id, revision, subject_kind, subject, topic, quote, source_at, learned_at, corrected_by,
      run_id, session_id, source_kind, source_id)
  VALUES
    (OLD.agent_id, OLD.id, OLD.revision, OLD.subject_kind, OLD.subject, OLD.topic, OLD.quote,
      OLD.source_at, OLD.learned_at, OLD.corrected_by, OLD.run_id, OLD.session_id, OLD.source_kind,
      OLD.source_id);
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION record_delivery_memory() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM agent_memories WHERE agent_id = OLD.agent_id AND source_kind = 'outcome' AND source_id = OLD.id;
    RETURN NULL;
  END IF;
  IF NEW.status <> 'sent' OR NEW.provider_message_id IS NULL OR NEW.completed_at IS NULL THEN
    DELETE FROM agent_memories WHERE agent_id = NEW.agent_id AND source_kind = 'outcome' AND source_id = NEW.id;
  ELSIF TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status
    OR OLD.provider_message_id IS NULL OR OLD.completed_at IS NULL THEN
    INSERT INTO agent_memories (agent_id, subject_kind, subject, topic, identity_key, fact, quote,
      run_id, session_id, source_kind, source_id, source_at)
    SELECT evidence.agent_id, 'outcome', title, 'Send', evidence.source_id::text, body, body,
      evidence.run_id, CASE WHEN evidence.run_id IS NULL THEN intent.session_id END, source_kind,
      source_id, source_at
    FROM memory_evidence evidence
    JOIN action_intents intent ON intent.id = NEW.intent_id
    WHERE source_kind = 'outcome' AND evidence.agent_id = NEW.agent_id AND source_id = NEW.id
    ON CONFLICT (agent_id, subject_kind, identity_key) DO NOTHING;
  END IF;
  RETURN NULL;
END;
$$;

-- What a session learned from a message goes when the message is removed or its text changes,
-- as the existing triggers already do for runs.
CREATE FUNCTION delete_session_memories_for_source() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM agent_memories WHERE agent_id = OLD.agent_id AND session_id IS NOT NULL
    AND source_kind = TG_ARGV[0] AND source_id = OLD.id;
  DELETE FROM agent_memory_evidence_revisions WHERE agent_id = OLD.agent_id AND session_id IS NOT NULL
    AND source_kind = TG_ARGV[0] AND source_id = OLD.id;
  RETURN NULL;
END;
$$;
CREATE TRIGGER email_session_memories_deleted AFTER DELETE ON email_messages
  FOR EACH ROW EXECUTE FUNCTION delete_session_memories_for_source('email');
CREATE TRIGGER email_session_memories_changed AFTER UPDATE OF agent_id, subject, body ON email_messages
  FOR EACH ROW WHEN ((OLD.agent_id, OLD.subject, OLD.body) IS DISTINCT FROM (NEW.agent_id, NEW.subject, NEW.body))
  EXECUTE FUNCTION delete_session_memories_for_source('email');
CREATE TRIGGER event_session_memories_deleted AFTER DELETE ON source_events
  FOR EACH ROW EXECUTE FUNCTION delete_session_memories_for_source('event');
CREATE TRIGGER event_session_memories_changed AFTER UPDATE OF agent_id, text ON source_events
  FOR EACH ROW WHEN ((OLD.agent_id, OLD.text) IS DISTINCT FROM (NEW.agent_id, NEW.text))
  EXECUTE FUNCTION delete_session_memories_for_source('event');

-- Conversation search. A bounded prefix keeps a huge message from failing to be stored.
CREATE INDEX source_events_words_idx ON source_events
  USING gin (to_tsvector('english', left(text, 20000)));
CREATE INDEX email_messages_words_idx ON email_messages
  USING gin (to_tsvector('english', left(subject || ' ' || coalesce(body, ''), 20000)));
CREATE INDEX outbound_actions_words_idx ON outbound_actions
  USING gin (to_tsvector('english', left(body, 20000)));
CREATE INDEX x_dm_messages_words_idx ON x_dm_messages
  USING gin (to_tsvector('english', left(body, 20000)));
