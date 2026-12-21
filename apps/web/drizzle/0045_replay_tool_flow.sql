UPDATE simulation_runs r SET tool_flow='follow_up' FROM follow_ups f
WHERE r.id=f.draft_run_id AND r.tool_flow IS NULL;
UPDATE simulation_runs r SET tool_flow='publication' FROM source_events e
WHERE r.id=e.run_id AND r.tool_flow IS NULL AND e.provider_event_id LIKE 'publication:%' AND e.payload->>'kind'='publication';
ALTER TABLE evaluation_cases ADD COLUMN tool_flow text,
  ADD COLUMN introduction_work boolean NOT NULL DEFAULT false;
UPDATE evaluation_cases c SET tool_flow=r.tool_flow, introduction_work=r.introduction_work
FROM simulation_runs r WHERE c.source_run_id=r.id AND c.agent_id=r.agent_id;
