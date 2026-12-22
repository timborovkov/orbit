-- The mission session an inbound email was handed to. Null for mail that was skipped or that a
-- run answered before sessions.
ALTER TABLE email_messages
  ADD COLUMN session_id uuid REFERENCES agent_sessions(id) ON DELETE SET NULL;
-- Mail no longer waits for a free run: the mission reads it when it gets to it.
ALTER TABLE email_messages DROP COLUMN waiting_for_capacity;

-- `session_id` here has always been the browser session, which one agent session opens many of.
ALTER TABLE browser_steps
  ADD COLUMN agent_session_id uuid REFERENCES agent_sessions(id) ON DELETE SET NULL;
