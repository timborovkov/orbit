ALTER TABLE x_dm_messages
  ADD COLUMN evaluation_configuration_id uuid,
  ADD CONSTRAINT x_dm_evaluation_configuration_fk
    FOREIGN KEY (agent_id, evaluation_configuration_id) REFERENCES agent_configurations(agent_id, id)
    ON DELETE SET NULL (evaluation_configuration_id);
