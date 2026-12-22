-- Every kind of X work spends one API balance, so one place says when X last found it empty.
ALTER TABLE x_reply_credentials ADD COLUMN out_of_credits_at timestamptz;
