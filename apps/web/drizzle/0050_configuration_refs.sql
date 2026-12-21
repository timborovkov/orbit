ALTER TABLE agent_configurations ADD UNIQUE (agent_id, id);
ALTER TABLE agents ADD COLUMN pinned_configuration_id uuid,
  ADD FOREIGN KEY (id, pinned_configuration_id) REFERENCES agent_configurations(agent_id, id) ON DELETE SET NULL (pinned_configuration_id);
CREATE TABLE configuration_tags (
  agent_id uuid NOT NULL,
  name text NOT NULL,
  configuration_id uuid NOT NULL,
  PRIMARY KEY (agent_id, name),
  FOREIGN KEY (agent_id, configuration_id) REFERENCES agent_configurations(agent_id, id) ON DELETE CASCADE
);
CREATE INDEX configuration_tags_by_version ON configuration_tags (configuration_id);
ALTER TABLE evaluation_comparisons ADD COLUMN left_tag text, ADD COLUMN right_tag text;
UPDATE agent_configurations c SET approval_settings = jsonb_build_object(
  'approvalTools', a.approval_tools, 'approvalExpiresAfterHours', a.approval_expires_after_hours,
  'approvalOnReject', a.approval_on_reject, 'approvalSpendCents', a.approval_spend_cents
) FROM agents a WHERE c.agent_id = a.id AND c.approval_settings IS NULL;

ALTER TABLE x_reply_credentials ADD COLUMN routine_min_version integer NOT NULL DEFAULT 1;
-- Pre-upgrade snapshots did not record the connected X account. Only the
-- latest revision is known to reflect the account active during this upgrade.
UPDATE x_reply_credentials x
SET routine_min_version = c.latest
FROM (SELECT agent_id, max(version) AS latest FROM agent_configurations GROUP BY agent_id) c
WHERE c.agent_id = x.agent_id;
