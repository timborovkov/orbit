-- 'rejected': a log-in with the stored password failed and waits for an administrator.
ALTER TABLE browser_accounts DROP CONSTRAINT browser_accounts_status_check;
ALTER TABLE browser_accounts ADD CONSTRAINT browser_accounts_status_check
  CHECK (status IN ('unknown', 'active', 'needs_login', 'rejected', 'challenge', 'failed'));
