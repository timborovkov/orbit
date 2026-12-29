-- Web search now asks Treg first and saves its sources, so the separate Treg search is gone.
-- Whoever could use it may search the web with the one that stays.
INSERT INTO audit (actor, action)
SELECT 'system:one-web-search', 'Replaced treg.web.search with web.search for ' || name FROM agents
WHERE enabled_tools ? 'treg.web.search';
UPDATE agents SET
  enabled_tools = (enabled_tools - 'treg.web.search' - 'web.search') || '["web.search"]',
  tool_access_revision = tool_access_revision + 1
WHERE enabled_tools ? 'treg.web.search';

-- A template that turned down the workspace's Treg search does not get the other one instead.
UPDATE templates SET
  tool_defaults = jsonb_set(tool_defaults, '{remove}',
    (tool_defaults->'remove') - 'treg.web.search' - 'web.search'
      || CASE WHEN tool_defaults->'remove' ? 'web.search'
          OR NOT tool_defaults->'grant' ? 'web.search' AND EXISTS (
            SELECT FROM controls WHERE controls.tool_defaults->'grant' ? 'treg.web.search'
              AND NOT controls.tool_defaults->'grant' ? 'web.search')
        THEN '["web.search"]'::jsonb ELSE '[]' END)
WHERE tool_defaults->'remove' ? 'treg.web.search';

-- An administrator who left web search out of the starting tools keeps it out.
UPDATE controls SET
  tool_defaults = jsonb_build_object(
    'grant', (tool_defaults->'grant') - 'treg.web.search' - 'web.search'
      || CASE WHEN tool_defaults->'remove' ? 'web.search' THEN '[]'::jsonb ELSE '["web.search"]' END,
    'remove', (tool_defaults->'remove') - 'treg.web.search'),
  tool_defaults_revision = tool_defaults_revision + 1
WHERE tool_defaults->'grant' ? 'treg.web.search';
UPDATE templates SET
  tool_defaults = jsonb_build_object(
    'grant', (tool_defaults->'grant') - 'treg.web.search' - 'web.search'
      || CASE WHEN tool_defaults->'remove' ? 'web.search' THEN '[]'::jsonb ELSE '["web.search"]' END,
    'remove', (tool_defaults->'remove') - 'treg.web.search')
WHERE tool_defaults->'grant' ? 'treg.web.search';
