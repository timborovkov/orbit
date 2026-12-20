-- True while an API client's draft keeps the agent pinned to the version it ran before.
ALTER TABLE agents ADD COLUMN draft_hold boolean NOT NULL DEFAULT false;
