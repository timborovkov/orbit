ALTER TABLE agents ADD COLUMN treg_contexts jsonb NOT NULL DEFAULT '["email","x","playground"]';
