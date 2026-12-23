import 'server-only';

import { sql } from 'drizzle-orm';

import { actionIntents } from '@/lib/schema';

/** The entry in the agent's log that asked for this, itself or through a delegated task. */
export const actionLogEntry = sql<number | null>`(
  SELECT split_part(CASE s.kind WHEN 'mission' THEN ${actionIntents.callKey} ELSE s.parent_call END, ':', 3)::int
  FROM agent_sessions s LEFT JOIN agent_sessions parent ON parent.id = s.parent_id
  WHERE s.id = ${actionIntents.sessionId} AND 'mission' IN (s.kind, parent.kind)
)`;
