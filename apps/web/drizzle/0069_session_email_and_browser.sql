-- The mission session an inbound email was handed to. Null for mail that was skipped or that a
-- run answered before sessions.
ALTER TABLE email_messages
  ADD COLUMN session_id uuid REFERENCES agent_sessions(id) ON DELETE SET NULL;
-- Mail no longer waits for a free run: the mission reads it when it gets to it.
ALTER TABLE email_messages DROP COLUMN waiting_for_capacity;

-- `session_id` here has always been the browser session, which one agent session opens many of.
ALTER TABLE browser_steps
  ADD COLUMN agent_session_id uuid REFERENCES agent_sessions(id) ON DELETE SET NULL;

-- A draft run that has not finished no longer answers its email, so receive those messages again
-- into the agent's inbox. The stored body is kept and nothing is fetched twice.
UPDATE jobs SET status = 'pending', attempts = 0, available_at = now(), claimed_by = NULL,
  claimed_at = NULL, claim_expires_at = NULL, finished_at = NULL
FROM email_messages m JOIN simulation_runs r ON r.id = m.run_id
WHERE jobs.id = m.receive_job_id AND jobs.status = 'completed'
  AND r.status IN ('queued', 'running') AND m.body IS NOT NULL;
UPDATE email_messages m SET run_id = NULL
FROM simulation_runs r, jobs j
WHERE r.id = m.run_id AND j.id = m.receive_job_id AND j.status = 'pending'
  AND r.status IN ('queued', 'running') AND m.body IS NOT NULL;
