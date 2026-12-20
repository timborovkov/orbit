ALTER TABLE usage_counters ADD COLUMN x_reads integer NOT NULL DEFAULT 0;
ALTER TABLE agents ALTER COLUMN budgets SET DEFAULT '{
  "dailySpendCents": 500,
  "monthlySpendCents": 5000,
  "dailyRequests": 10000,
  "monthlyRequests": 30000,
  "dailyOutboundActions": 50,
  "monthlyOutboundActions": 1000,
  "maxConcurrentRuns": 1,
  "maxToolStepsPerRun": 10,
  "runDeadlineSeconds": 300,
  "dailyXReads": 1000
}'::jsonb;
