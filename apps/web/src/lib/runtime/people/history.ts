import { sql } from 'drizzle-orm';

import { db } from '@/lib/db';

type ActivitySource = {
  agentId: string;
  agentName: string;
  threadId: string | null;
  runId: string | null;
  providerId: string | null;
  sourceId: string;
};
type ActivityKind = string;
type Interaction = {
  kind: ActivityKind;
  channel: string;
  sent: boolean;
  eventKey: string;
  occurredAt: Date | string;
  title: string;
  sources: ActivitySource[];
};

const interactionsPerPage = 30;

export async function listPersonInteractions(personId: string, page: number, agentId?: string) {
  const emailScope = agentId ? sql`and email.agent_id = ${agentId}` : sql``;
  const eventScope = agentId ? sql`and post.agent_id = ${agentId}` : sql``;
  const rows = await db().execute<Interaction>(sql`
    with identities as (
      select id from person_identities where person_id = ${personId}
    ), activity as (
      select 'email' as kind, email.resend_email_id as event_key, email.received_at as occurred_at,
        coalesce(nullif(email.subject, ''), '(No subject)') as title, email.agent_id,
        email.thread_id, null::uuid as run_id, email.resend_email_id as provider_id, email.id as source_id,
        'email' as channel, false as sent
      from email_messages email join identities on email.person_identity_id = identities.id
      where true ${emailScope}
      union all
      select 'reply', coalesce(reply.provider_message_id, reply.id::text),
        coalesce(reply.completed_at, reply.dispatched_at, reply.created_at),
        case when email.subject ~* '^re:' then email.subject else 'Re: ' || coalesce(nullif(email.subject, ''), '(No subject)') end,
        reply.agent_id, email.thread_id, null::uuid, coalesce(reply.provider_message_id, reply.id::text), email.id,
        'email', true
      from email_messages email join identities on email.person_identity_id = identities.id
      join outbound_actions reply on reply.email_message_id = email.id and reply.agent_id = email.agent_id
      where reply.action_type = 'email.send' and reply.status = 'sent' ${emailScope}
      union all
      select post.provider, jsonb_build_array(post.account_id, post.provider_event_id)::text,
        coalesce(post.provider_created_at, post.ingested_at),
        left(post.text, 280), post.agent_id, null::uuid, post.run_id, post.provider_event_id, post.id,
        post.provider, false
      from source_events post join identities on post.person_identity_id = identities.id
      where true ${eventScope}
      union all
      select 'reply', reply.id::text, coalesce(reply.completed_at, reply.dispatched_at, reply.created_at),
        coalesce(nullif(left(reply.body, 280), ''), reply.action_type), reply.agent_id,
        null::uuid, post.run_id,
        case when reply.provider <> 'x-fixture' then reply.provider_message_id end, post.id,
        post.provider, true
      from source_events post join identities on post.person_identity_id = identities.id
      join action_intents intent on intent.run_id = post.run_id and intent.agent_id = post.agent_id
      join outbound_actions reply on reply.intent_id = intent.id and reply.agent_id = post.agent_id
      where reply.status = 'sent' and reply.email_message_id is null
        and intent.recipients ?| array[post.author_id, 'x:' || post.author_id] ${eventScope}
      union all
      select 'reply', sent.id::text, coalesce(sent.completed_at, sent.dispatched_at, sent.created_at),
        coalesce(nullif(left(sent.body, 280), ''), sent.action_type), sent.agent_id, null::uuid, null::uuid,
        case when sent.provider <> 'x-fixture' then sent.provider_message_id end, sent.id, identity.channel, true
      from person_identities identity
      join action_intents intent on intent.session_id is not null
        and intent.recipients ?| array[identity.identity_key, identity.channel || ':' || identity.identity_key]
      join outbound_actions sent on sent.intent_id = intent.id and sent.agent_id = intent.agent_id
      where identity.person_id = ${personId} and sent.status = 'sent' and sent.email_message_id is null
        ${agentId ? sql`and sent.agent_id = ${agentId}` : sql``}
    ), events as (
      select kind, channel, sent, event_key, max(occurred_at) as occurred_at, min(title) as title
      from activity group by kind, channel, sent, event_key
      order by occurred_at desc, channel, kind, event_key
      limit ${interactionsPerPage + 1} offset ${(page - 1) * interactionsPerPage}
    )
    select events.kind, events.channel, events.sent, events.event_key as "eventKey", events.occurred_at as "occurredAt", events.title,
      jsonb_agg(jsonb_build_object(
        'agentId', activity.agent_id, 'agentName', agents.name, 'threadId', activity.thread_id,
        'runId', activity.run_id, 'providerId', activity.provider_id, 'sourceId', activity.source_id
      ) order by agents.name, activity.agent_id) as sources
    from events join activity using (kind, channel, sent, event_key) join agents on agents.id = activity.agent_id
    group by events.kind, events.channel, events.sent, events.event_key, events.occurred_at, events.title
    order by events.occurred_at desc, events.channel, events.kind, events.event_key
  `);
  return {
    interactions: rows.slice(0, interactionsPerPage),
    hasOlder: rows.length > interactionsPerPage,
  };
}

/** What an agent wrote down for itself about someone, with the words it came from. */
export async function listPersonNotes(agentId: string, personId: string, page = 1) {
  return db().execute<{
    id: string;
    sourceId: string;
    summary: string;
    excerpt: string;
    createdAt: Date | string;
    threadId: string | null;
    runId: string | null;
    postId: string | null;
    channel: string;
  }>(sql`
    select note.id, note.summary, note.excerpt, note.created_at as "createdAt",
      coalesce(email.id, post.id) as "sourceId", email.thread_id as "threadId", post.run_id as "runId", post.provider_event_id as "postId",
      identity.channel
    from person_relationship_notes note
    left join email_messages email on email.id = note.email_message_id and email.agent_id = note.agent_id
    left join source_events post on post.id = note.source_event_id and post.agent_id = note.agent_id
    join person_identities identity on identity.id = coalesce(email.person_identity_id, post.person_identity_id)
    where note.agent_id = ${agentId} and identity.person_id = ${personId}
    order by note.created_at desc, note.id desc
    limit ${interactionsPerPage} offset ${(page - 1) * interactionsPerPage}
  `);
}

export async function getPersonContextForAgent(agentId: string, personId: string, page = 1) {
  const [history, notes] = await Promise.all([
    listPersonInteractions(personId, page, agentId),
    listPersonNotes(agentId, personId, page),
  ]);
  return { ...history, notes };
}
