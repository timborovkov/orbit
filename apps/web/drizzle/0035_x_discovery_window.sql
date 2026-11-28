ALTER TABLE discovery_cursors ADD COLUMN IF NOT EXISTS until_id text;
ALTER TABLE discovery_cursors ADD COLUMN IF NOT EXISTS high_water_id text;
