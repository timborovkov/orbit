ALTER TABLE x_reply_credentials ADD COLUMN trend_snapshot jsonb;
ALTER TABLE x_reply_credentials ADD COLUMN engagement_access jsonb NOT NULL DEFAULT '{}';
