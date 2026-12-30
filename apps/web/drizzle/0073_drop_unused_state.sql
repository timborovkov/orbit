-- Where the scheduled X searches of runs had got to. Agents search for themselves now.
DROP TABLE discovery_cursors;
-- The posting mode and interval moved into the routine settings and limits with 0071.
ALTER TABLE x_reply_credentials DROP COLUMN post_interval_hours, DROP COLUMN post_automatic;
