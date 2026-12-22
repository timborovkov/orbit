-- Every kind of X work spends one API balance, so one place says since when it is empty.
ALTER TABLE x_reply_credentials ADD COLUMN out_of_credits_at timestamptz;
