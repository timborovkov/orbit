ALTER TABLE introduction_proposals
  ADD COLUMN dismissed_at timestamptz,
  ADD COLUMN dismissed_by text,
  ADD CONSTRAINT introduction_proposals_dismissal_pair
    CHECK ((dismissed_at IS NULL) = (dismissed_by IS NULL));
