-- Every agent has a browser and may read public pages with it, signed out, unless an administrator
-- decides otherwise. What it may publish or change on a site stays as it was set.
ALTER TABLE agents ALTER COLUMN browser_open_web SET DEFAULT true;

INSERT INTO audit (actor, action)
SELECT 'system:browser-default', 'Allowed reading the open web for agent ' || a.id FROM agents a
WHERE NOT a.browser_open_web AND NOT EXISTS (
  SELECT 1 FROM audit WHERE action = 'Stopped reading the open web for agent ' || a.id
);
UPDATE agents a SET browser_open_web = true
WHERE NOT a.browser_open_web AND NOT EXISTS (
  SELECT 1 FROM audit WHERE action = 'Stopped reading the open web for agent ' || a.id
);

INSERT INTO audit (actor, action)
SELECT 'system:browser-default', 'Enabled browser.task for ' || a.name FROM agents a
WHERE NOT a.enabled_tools ? 'browser.task' AND NOT EXISTS (
  SELECT 1 FROM audit WHERE action = 'Disabled browser.task for ' || a.name
);
UPDATE agents a SET enabled_tools = a.enabled_tools || '["browser.task"]',
  tool_access_revision = a.tool_access_revision + 1
WHERE NOT a.enabled_tools ? 'browser.task' AND NOT EXISTS (
  SELECT 1 FROM audit WHERE action = 'Disabled browser.task for ' || a.name
);

UPDATE controls SET
  tool_defaults = jsonb_set(tool_defaults, '{grant}', (tool_defaults->'grant') || '["browser.task"]'),
  tool_defaults_revision = tool_defaults_revision + 1
WHERE NOT tool_defaults->'grant' ? 'browser.task'
  AND NOT tool_defaults->'remove' ? 'browser.task';
