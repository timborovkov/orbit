ALTER TABLE agents ADD COLUMN tool_exceptions jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN tool_access_revision integer NOT NULL DEFAULT 1;
ALTER TABLE simulation_runs ADD COLUMN tool_flow text;
ALTER TABLE action_intents ADD COLUMN tool_stage text;
-- Preserve opt-outs saved by deployments that used the original context switches.
UPDATE agents a SET tool_exceptions = COALESCE((
  SELECT jsonb_agg(jsonb_build_object('tool', grant_id, 'channel', context_id))
  FROM jsonb_array_elements_text(a.enabled_tools) grant_id
  CROSS JOIN unnest(ARRAY['playground','x','email']) context_id
  WHERE grant_id LIKE 'treg.%' AND NOT (a.treg_contexts ? context_id)
), '[]'::jsonb);
ALTER TABLE controls ADD COLUMN tool_defaults jsonb NOT NULL DEFAULT '{"grant":[],"remove":[],"exceptions":[],"removeExceptions":[]}',
 ADD COLUMN tool_defaults_revision integer NOT NULL DEFAULT 1;
ALTER TABLE templates ADD COLUMN tool_defaults jsonb NOT NULL DEFAULT '{"grant":[],"remove":[],"exceptions":[],"removeExceptions":[]}';
