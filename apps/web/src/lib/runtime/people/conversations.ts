import { type SQL, sql } from 'drizzle-orm';

import { db } from '@/lib/db';
import { loginMail } from '@/lib/runtime/browser/codes';

const RESULTS = 8;
/** More than are returned, to make up for log-in mail that is left out. */
const CANDIDATES = 32;

export interface ConversationHit {
  id: string;
  channel: string;
  kind: 'received' | 'sent' | 'rejected draft' | 'note';
  author: string | null;
  title: string | null;
  excerpt: string;
  at: string;
  personId: string | null;
}

/**
 * Everything said to and by one agent, on every channel. Each branch narrows by agent, words and
 * person on its own index before the results are merged.
 */
export async function searchConversations(
  agentId: string,
  { query, personId }: { query?: string; personId?: string },
): Promise<ConversationHit[]> {
  const terms = sql`websearch_to_tsquery('english', ${query ?? ''})`;
  const branch = (options: {
    columns: SQL;
    from: SQL;
    where: SQL;
    /** Must match the expression of the table's word index. */
    words: SQL;
    at: SQL;
    person: SQL;
  }) => sql`(
    SELECT ${options.columns}, ${options.at} AS at, ${options.words} AS words
    FROM ${options.from}
    WHERE ${options.where}
      ${query ? sql`AND to_tsvector('english', ${options.words}) @@ ${terms}` : sql``}
      ${personId ? sql`AND ${options.person}` : sql``}
    ORDER BY ${options.at} DESC LIMIT 200)`;

  const identities = sql`(SELECT id FROM person_identities WHERE person_id = ${personId ?? null})`;
  // Sent actions name their recipient the way each channel does.
  const recipient = sql`(message.person_identity_id IN ${identities} OR intent.recipients ?| ARRAY(
    SELECT unnest(ARRAY[identity_key, channel || ':' || identity_key])
    FROM person_identities WHERE person_id = ${personId ?? null}))`;

  const rows = await db().execute<
    Omit<ConversationHit, 'at'> & { at: Date | string; mail: string | null }
  >(sql`
    WITH found AS (
      ${branch({
        columns: sql`post.id, post.provider AS channel, 'received' AS kind,
          coalesce('@' || nullif(post.author_username, ''), post.author_name) AS author,
          NULL AS title, post.person_identity_id AS identity_id`,
        from: sql`source_events post`,
        where: sql`post.agent_id = ${agentId} AND post.text <> ''`,
        words: sql`left(post.text, 20000)`,
        at: sql`coalesce(post.provider_created_at, post.ingested_at)`,
        person: sql`post.person_identity_id IN ${identities}`,
      })}
      UNION ALL
      ${branch({
        columns: sql`email.id, 'email', 'received', email.sender, email.subject, email.person_identity_id`,
        from: sql`email_messages email`,
        where: sql`email.agent_id = ${agentId} AND email.body <> ''`,
        words: sql`left(email.subject || ' ' || coalesce(email.body, ''), 20000)`,
        at: sql`email.received_at`,
        person: sql`email.person_identity_id IN ${identities}`,
      })}
      UNION ALL
      ${branch({
        columns: sql`dm.id, 'x_dm', CASE WHEN dm.sender_id = dm.account_id THEN 'sent' ELSE 'received' END,
          NULL, NULL, sender.id`,
        from: sql`x_dm_messages dm
          LEFT JOIN person_identities sender ON sender.channel = 'x' AND sender.identity_key = dm.sender_id`,
        where: sql`dm.agent_id = ${agentId}`,
        words: sql`left(dm.body, 20000)`,
        at: sql`dm.occurred_at`,
        person: sql`sender.id IN ${identities}`,
      })}
      UNION ALL
      ${branch({
        columns: sql`sent.id, coalesce(sent.provider, split_part(sent.action_type, '.', 1)), 'sent', NULL,
          sent.action_type, message.person_identity_id`,
        from: sql`outbound_actions sent JOIN action_intents intent ON intent.id = sent.intent_id
          LEFT JOIN email_messages message ON message.id = sent.email_message_id`,
        where: sql`sent.agent_id = ${agentId} AND sent.status = 'sent' AND sent.body <> ''`,
        words: sql`left(sent.body, 20000)`,
        at: sql`coalesce(sent.completed_at, sent.created_at)`,
        person: recipient,
      })}
      UNION ALL
      ${branch({
        columns: sql`intent.id, split_part(intent.action_type, '.', 1), 'rejected draft', NULL,
          concat_ws('. ', intent.action_type, 'Reviewer: ' || nullif(intent.review_note, 'expired')),
          NULL::uuid`,
        from: sql`action_intents intent`,
        where: sql`intent.agent_id = ${agentId} AND intent.review_status = 'rejected'
          AND intent.payload->>'draft' <> ''`,
        words: sql`left(intent.payload->>'draft' || ' ' || coalesce(intent.review_note, ''), 20000)`,
        at: sql`coalesce(intent.reviewed_at, intent.created_at)`,
        person: sql`intent.recipients ?| ARRAY(
          SELECT unnest(ARRAY[identity_key, channel || ':' || identity_key])
          FROM person_identities WHERE person_id = ${personId ?? null})`,
      })}
      UNION ALL
      ${branch({
        columns: sql`coalesce(email.id, post.id), identity.channel, 'note', NULL, 'Note about this conversation',
          identity.id`,
        from: sql`person_relationship_notes note
          LEFT JOIN email_messages email ON email.id = note.email_message_id
          LEFT JOIN source_events post ON post.id = note.source_event_id
          JOIN person_identities identity
            ON identity.id = coalesce(email.person_identity_id, post.person_identity_id)`,
        where: sql`note.agent_id = ${agentId}`,
        words: sql`left(note.summary, 20000)`,
        at: sql`note.created_at`,
        person: sql`identity.id IN ${identities}`,
      })}
    ), best AS (
      SELECT * FROM found
      ORDER BY ${query ? sql`ts_rank_cd(to_tsvector('english', words), ${terms}) DESC,` : sql``} at DESC, id
      LIMIT ${CANDIDATES}
    )
    SELECT best.id, best.channel, best.kind, best.author, best.title, best.at,
      identity.person_id AS "personId",
      CASE WHEN best.channel = 'email' AND best.kind = 'received' THEN best.words END AS mail,
      ${
        query
          ? sql`ts_headline('english', best.words, ${terms},
              'StartSel="", StopSel="", MaxFragments=2, MaxWords=80, MinWords=30')`
          : sql`left(best.words, 800)`
      } AS excerpt
    FROM best LEFT JOIN person_identities identity ON identity.id = best.identity_id
  `);
  // The browser uses log-in codes by itself. They stay out of the agent's context.
  const isLoginMail = await loginMail(db(), agentId);
  const shown = rows.filter(
    ({ mail, author, title }) =>
      mail === null || !isLoginMail({ sender: author ?? '', subject: title ?? '', body: mail }),
  );
  return shown.slice(0, RESULTS).map(({ mail: _, ...row }) => ({
    ...row,
    excerpt: row.excerpt.slice(0, 1200),
    at: new Date(row.at).toISOString(),
  }));
}
