-- An archived agent is a stopped one that is out of the way. Restoring clears the date and leaves
-- it stopped, so whatever refuses work of a stopped agent also refuses it for an archived one.
ALTER TABLE agents ADD COLUMN archived_at timestamptz;
ALTER TABLE agents ADD CONSTRAINT archived_agents_are_stopped
  CHECK (archived_at IS NULL OR lifecycle = 'stopped');
