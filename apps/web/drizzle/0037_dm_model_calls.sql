ALTER TABLE x_dm_messages
  ADD COLUMN evaluation_configuration_id uuid,
  ADD COLUMN model_call jsonb,
  ADD CONSTRAINT x_dm_evaluation_configuration_fk
    FOREIGN KEY (agent_id, evaluation_configuration_id) REFERENCES agent_configurations(agent_id, id)
    ON DELETE SET NULL (evaluation_configuration_id);

CREATE INDEX x_dm_model_call_history ON x_dm_messages (agent_id, ((model_call->>'startedAt')) DESC)
  WHERE model_call IS NOT NULL;
