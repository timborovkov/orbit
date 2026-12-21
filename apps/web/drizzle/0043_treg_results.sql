ALTER TABLE treg_usage ADD COLUMN result_status text NOT NULL DEFAULT 'submitted',
 ADD COLUMN excerpt text, ADD COLUMN media_key text, ADD COLUMN poll_task text,
 ADD COLUMN credential_binding text, ADD COLUMN poll_count integer NOT NULL DEFAULT 0;
