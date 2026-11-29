ALTER TABLE simulation_runs DROP CONSTRAINT simulation_runs_origin_check;
ALTER TABLE simulation_runs ADD CONSTRAINT simulation_runs_origin_check
  CHECK (origin IN ('playground', 'email', 'discovery', 'replay', 'channel', 'admin_chat')
    AND (origin <> 'channel' OR channel IS NOT NULL)
    AND (origin <> 'admin_chat' OR channel IS NULL));

CREATE INDEX simulation_runs_admin_chat_thread
  ON simulation_runs(agent_id, actor, created_at DESC, id DESC) WHERE origin = 'admin_chat';
