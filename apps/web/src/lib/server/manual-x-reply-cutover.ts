import 'server-only';

import { eq, sql } from 'drizzle-orm';

import { db } from '@/lib/db';
import { lockApprovalAgent } from '@/lib/runtime/approval-work';
import { agents, audit } from '@/lib/schema';

export async function setManualXReplyReview(actor: string, agentId: string, enabled: boolean) {
  return db().transaction(async (tx) => {
    const agent = await lockApprovalAgent(tx, agentId);
    if (!agent) return { error: 'Agent not found.' };
    if (agent.manualXReplyReview === enabled) return {};
    if (enabled) {
      // Some historical shadow runs have a saved draft but never created an intent.
      // Conversely, channel tools can create an intent without a result action.
      await tx.execute(sql`
        with legacy as (
          select r.id as run_id, null::uuid as session_id, e.id as event_id, e.provider_event_id as post_id,
            'run:' || r.id || ':' || (a.ordinality - 1) as origin_key,
            coalesce(model.draft, a.value->>'draft') as draft,
            coalesce(model.rationale, a.value->>'reason') as rationale, r.created_at,
            i.id as intent_id
          from simulation_runs r
          cross join lateral jsonb_array_elements(
            case when jsonb_typeof(r.result->'actions') = 'array' and r.result->'actions' <> '[]'::jsonb
              then r.result->'actions'
              else coalesce((select step->'decision'->'actions'
                from jsonb_array_elements(r.result->'steps') step
                where step->>'stage' = 'main' limit 1), '[]'::jsonb)
            end
          ) with ordinality a(value, ordinality)
          -- The gateway can reuse an earlier run's intent and return that intent's wording.
          -- The saved model decision retains this run's independently authored draft.
          left join lateral (
            select candidate->>'draft' as draft, candidate->>'reason' as rationale
            from jsonb_array_elements(r.result->'steps') step
            cross join lateral jsonb_array_elements(step->'decision'->'actions') candidate
            where step->>'stage' = 'main' and candidate->>'type' in ('reply', 'x.reply')
              and jsonb_typeof(candidate->'draft') = 'string' and candidate->>'draft' ~ '[^[:space:]]'
            limit 1
          ) model on a.value->>'type' in ('reply', 'x.reply')
          left join action_intents i on i.id::text = a.value->>'intentId'
            and i.agent_id = r.agent_id and i.run_id = r.id
          join source_events e on e.run_id = coalesce(i.tool_target_run_id, r.id)
            and e.agent_id = r.agent_id and e.provider = 'x'
          left join outbound_actions o on o.intent_id = i.id and o.agent_id = r.agent_id
          where r.agent_id = ${agentId} and r.origin in ('discovery','channel')
            and r.status in ('completed', 'awaiting_approval')
            and e.provider_event_id ~ '^[1-9][0-9]{0,18}$'
            and a.value->>'type' in ('reply', 'x.reply')
            and a.value->>'replyReviewId' is null
            and (model.draft is not null or
              (jsonb_typeof(a.value->'draft') = 'string' and a.value->>'draft' ~ '[^[:space:]]'))
            and (i.review_status is distinct from 'rejected' or i.review_note = 'expired')
            and o.dispatched_at is null and o.dispatch_attempt is null and o.provider is null
            and (o.status is null or o.status not in ('sending', 'sent'))
        ), intent_drafts as (
          select i.run_id, i.session_id, e.id as event_id, e.provider_event_id as post_id,
            'intent:' || i.id as origin_key, i.payload->>'draft' as draft,
            i.payload->>'reason' as rationale, i.created_at, i.id as intent_id
          from action_intents i
          left join simulation_runs r on r.id = i.run_id and r.agent_id = i.agent_id
          left join agent_sessions s on s.id = i.session_id and not s.simulated
          join source_events e on e.agent_id = i.agent_id and e.provider = 'x'
            and case when i.session_id is null
              then e.run_id = coalesce(i.tool_target_run_id, i.run_id)
              else e.provider_event_id = i.payload->>'postId' end
          left join outbound_actions o on o.intent_id = i.id and o.agent_id = i.agent_id
          where i.agent_id = ${agentId} and i.action_type in ('reply', 'x.reply')
            and (r.origin in ('discovery','channel') or s.id is not null)
            and e.provider_event_id ~ '^[1-9][0-9]{0,18}$'
            and jsonb_typeof(i.payload->'draft') = 'string' and i.payload->>'draft' ~ '[^[:space:]]'
            and (i.review_status is distinct from 'rejected' or i.review_note = 'expired')
            and o.dispatched_at is null and o.dispatch_attempt is null and o.provider is null
            and (o.status is null or o.status not in ('sending', 'sent'))
            and not exists (select 1 from legacy l where l.intent_id = i.id)
        ), drafts as (
          select d.*, coalesce(i.payload->>'originalDraft', d.draft) as original,
            case when i.payload->>'draft' is distinct from i.payload->>'originalDraft'
              and i.payload->>'originalDraft' is not null
              then i.payload->>'draft' end as edit,
            i.reviewed_by, i.reviewed_at
          from (select * from legacy union all select * from intent_drafts) d
          left join action_intents i on i.id = d.intent_id
        ), imported as (
          insert into x_reply_reviews
            (agent_id, run_id, session_id, source_event_id, post_id, origin_key, original_draft, rationale, created_at, revision)
          select ${agentId}::uuid, run_id, session_id, event_id, post_id, origin_key, original, rationale, created_at,
            case when edit is null then 0 else 1 end
          from drafts
          on conflict (agent_id, origin_key) do nothing
          returning id, origin_key
        )
        insert into x_reply_review_edits (review_id, revision, body, actor, created_at)
        select r.id, 1, d.edit, coalesce(d.reviewed_by, 'system:legacy-x-review'),
          coalesce(d.reviewed_at, d.created_at)
        from imported r join drafts d on d.origin_key = r.origin_key where d.edit is not null
      `);
      await tx.execute(sql`
        with converted as (
          update action_intents i
          set moved_to_manual_review = true, review_status = null, review_expires_at = null,
            decision = 'suppressed', reasons = '["Moved to manual X reply review."]'::jsonb
          where i.agent_id = ${agentId}
            and (i.action_type = 'x.reply' or (i.action_type = 'reply' and exists (
              select 1 from source_events e where e.agent_id = i.agent_id and e.provider = 'x'
                and e.run_id = coalesce(i.tool_target_run_id, i.run_id)
            )))
            and not i.moved_to_manual_review
            and (i.review_status = 'pending' or i.decision = 'allow' or exists (
              select 1 from outbound_actions o where o.intent_id = i.id
                and o.status = 'queued' and o.dispatched_at is null and o.dispatch_attempt is null and o.provider is null
            ))
            and not exists (select 1 from outbound_actions o where o.intent_id = i.id
              and (o.dispatched_at is not null or o.dispatch_attempt is not null
                or o.provider is not null or o.status in ('sending','sent')))
          returning i.id
        )
        update outbound_actions o
        set status = 'blocked', reason = 'Moved to manual X reply review.',
          completed_at = now(), updated_at = now()
        from converted c where o.intent_id = c.id and o.status = 'queued'
      `);
    }
    await tx.update(agents).set({ manualXReplyReview: enabled }).where(eq(agents.id, agentId));
    await tx.insert(audit).values({
      actor,
      action: (enabled ? 'Enabled' : 'Disabled') + ' manual X reply review for ' + agent.name,
    });
    return {};
  });
}
