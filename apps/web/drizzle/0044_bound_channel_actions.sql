ALTER TABLE action_intents ADD COLUMN tool_target_run_id uuid REFERENCES simulation_runs(id);
