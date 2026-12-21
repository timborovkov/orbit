ALTER TABLE people ADD COLUMN internal_name text;

CREATE TABLE person_email_confirmations (
  identity_id uuid PRIMARY KEY REFERENCES person_identities(id) ON DELETE CASCADE,
  id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  person_id uuid NOT NULL REFERENCES people(id),
  identity_revision integer NOT NULL,
  address text NOT NULL,
  confirmed_by text NOT NULL,
  confirmed_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE agent_introduction_recipients (
  agent_id uuid PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE,
  id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  person_id uuid NOT NULL REFERENCES people(id),
  identity_id uuid REFERENCES person_identities(id) ON DELETE SET NULL,
  confirmation_id uuid NOT NULL,
  address text NOT NULL
);
