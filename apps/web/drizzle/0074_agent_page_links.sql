-- An agent's conversations and earlier work have pages of their own.
CREATE OR REPLACE VIEW message_evidence AS
  SELECT 'email'::text AS source_kind, id AS source_id, agent_id, run_id, received_at AS source_at,
    subject AS title, sender AS author, body, 'Original inbound message'::text AS label,
    '/agents/' || agent_id || '/conversations?emailThread=' || thread_id || '&emailMessage=' || id
      || '#message-' || id AS href,
    'Open email thread'::text AS link_label, 'email'::text AS channel, person_identity_id,
    received_at AS observed_at
  FROM email_messages WHERE body <> ''
  UNION ALL
  SELECT 'event', id, agent_id, run_id, coalesce(provider_created_at, ingested_at), NULL,
    coalesce(nullif('@' || author_username, '@'), author_name), text, 'Original channel event',
    '/agents/' || agent_id || coalesce('/activity/history?run=' || run_id || '#run-' || run_id, ''),
    CASE WHEN run_id IS NULL THEN 'Open agent' ELSE 'View originating run' END, provider,
    person_identity_id, ingested_at
  FROM source_events WHERE text <> '';
