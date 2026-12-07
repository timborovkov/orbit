ALTER TABLE agents ADD COLUMN manual_x_reply_review boolean NOT NULL DEFAULT false;
ALTER TABLE action_intents ADD COLUMN moved_to_manual_review boolean NOT NULL DEFAULT false;

CREATE TABLE x_reply_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id uuid NOT NULL,
  run_id uuid NOT NULL,
  source_event_id uuid NOT NULL,
  post_id text NOT NULL,
  origin_key text NOT NULL,
  original_draft text NOT NULL,
  rationale text,
  created_at timestamptz NOT NULL DEFAULT now(),
  revision integer NOT NULL DEFAULT 0,
  opened_at timestamptz,
  opened_by text,
  opened_text text,
  UNIQUE (agent_id, origin_key),
  UNIQUE (agent_id, id),
  FOREIGN KEY (agent_id, run_id) REFERENCES simulation_runs(agent_id, id) ON DELETE CASCADE,
  FOREIGN KEY (agent_id, source_event_id) REFERENCES source_events(agent_id, id) ON DELETE CASCADE
);

CREATE INDEX x_reply_reviews_post ON x_reply_reviews (agent_id, post_id, created_at DESC);

CREATE TABLE x_reply_review_edits (
  review_id uuid NOT NULL REFERENCES x_reply_reviews(id) ON DELETE CASCADE,
  revision integer NOT NULL,
  body text NOT NULL,
  actor text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (review_id, revision)
);

CREATE TABLE x_reply_review_outcomes (
  review_id uuid PRIMARY KEY,
  agent_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('posted', 'rejected', 'dismissed')),
  category text CHECK (category IN ('conversation', 'wording')),
  note text,
  final_text text,
  published_post_id text,
  actor text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (agent_id, review_id) REFERENCES x_reply_reviews(agent_id, id) ON DELETE CASCADE,
  UNIQUE (agent_id, published_post_id),
  CHECK ((status = 'posted') = (final_text IS NOT NULL)),
  CHECK (status = 'rejected' OR (category IS NULL AND note IS NULL)),
  CHECK (status = 'posted' OR published_post_id IS NULL)
);

CREATE INDEX x_reply_review_outcomes_recent ON x_reply_review_outcomes (agent_id, status, created_at DESC);
