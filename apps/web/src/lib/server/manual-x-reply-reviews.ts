import 'server-only';

import { and, desc, eq, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import { z } from 'zod';

import { requireAdmin } from '@/lib/auth';
import { db } from '@/lib/db';
import { lockApprovalAgent } from '@/lib/runtime/approval-work';
import { postToMission } from '@/lib/runtime/sessions/store';
import {
  manualReplyDraft,
  replyRejectionCategory,
  xPublishedReplyId,
  xReplyComposer,
} from '@/lib/runtime/x/manual-reply-input';
import { xPostId } from '@/lib/runtime/x/reply-input';
import {
  audit,
  sourceEvents,
  xReplyReviewEdits,
  xReplyReviewOutcomes,
  xReplyReviews,
} from '@/lib/schema';

const pageSize = 12;
const scope = (agentId: string) => eq(xReplyReviews.agentId, agentId);
const outcomeJoin = and(
  eq(xReplyReviewOutcomes.reviewId, xReplyReviews.id),
  eq(xReplyReviewOutcomes.agentId, xReplyReviews.agentId),
);
const latestEdit = sql<string | null>`(
  select body from x_reply_review_edits where review_id = ${xReplyReviews.id}
  order by revision desc limit 1
)`;

export async function getXReplyReviews(
  agentId: string,
  history: boolean,
  requestedPage: number,
  exampleId?: string,
) {
  await requireAdmin();
  const store = db();
  const [focused] = exampleId
    ? await store
        .select({ postId: xReplyReviews.postId, outcome: xReplyReviewOutcomes.status })
        .from(xReplyReviews)
        .leftJoin(xReplyReviewOutcomes, outcomeJoin)
        .where(and(scope(agentId), eq(xReplyReviews.id, exampleId)))
    : [];
  history = focused ? focused.outcome !== null : history;
  const visible = and(
    scope(agentId),
    history ? isNotNull(xReplyReviewOutcomes.reviewId) : isNull(xReplyReviewOutcomes.reviewId),
  );
  const [counts] = await store
    .select({
      posts: sql<number>`count(distinct ${xReplyReviews.postId}) filter (
      where ${history ? isNotNull(xReplyReviewOutcomes.reviewId) : isNull(xReplyReviewOutcomes.reviewId)}
    )::int`,
      pending: sql<number>`count(*) filter (where ${xReplyReviewOutcomes.reviewId} is null)::int`,
    })
    .from(xReplyReviews)
    .leftJoin(xReplyReviewOutcomes, outcomeJoin)
    .where(scope(agentId));
  const pages = Math.max(1, Math.ceil(counts.posts / pageSize));
  const page = Math.min(requestedPage, pages);
  const selected = store
    .select({
      postId: xReplyReviews.postId,
      newest: sql<Date>`max(${xReplyReviews.createdAt})`.as('newest'),
    })
    .from(xReplyReviews)
    .leftJoin(xReplyReviewOutcomes, outcomeJoin)
    .where(visible)
    .groupBy(xReplyReviews.postId)
    .orderBy(
      ...(focused ? [desc(sql`${xReplyReviews.postId} = ${focused.postId}`)] : []),
      desc(sql`max(${xReplyReviews.createdAt})`),
      desc(xReplyReviews.postId),
    )
    .limit(pageSize)
    .offset((page - 1) * pageSize)
    .as('review_page');
  const rows = await store
    .select({
      id: xReplyReviews.id,
      runId: xReplyReviews.runId,
      sessionId: xReplyReviews.sessionId,
      postId: xReplyReviews.postId,
      threadId: sourceEvents.threadId,
      source: sourceEvents.text,
      authorId: sourceEvents.authorId,
      authorName: sourceEvents.authorName,
      authorUsername: sourceEvents.authorUsername,
      original: xReplyReviews.originalDraft,
      rationale: xReplyReviews.rationale,
      edited: latestEdit,
      revision: xReplyReviews.revision,
      openedAt: xReplyReviews.openedAt,
      openedText: xReplyReviews.openedText,
      outcome: xReplyReviewOutcomes,
      siblingsPosted: sql<number>`(
      select count(*)::int from x_reply_reviews sibling
      join x_reply_review_outcomes o on o.review_id = sibling.id and o.agent_id = sibling.agent_id
      where sibling.agent_id = ${xReplyReviews.agentId} and sibling.post_id = ${xReplyReviews.postId}
        and sibling.id <> ${xReplyReviews.id} and o.status = 'posted'
    )`,
    })
    .from(xReplyReviews)
    .innerJoin(selected, eq(selected.postId, xReplyReviews.postId))
    .innerJoin(
      sourceEvents,
      and(
        eq(sourceEvents.id, xReplyReviews.sourceEventId),
        eq(sourceEvents.agentId, xReplyReviews.agentId),
      ),
    )
    .leftJoin(xReplyReviewOutcomes, outcomeJoin)
    .where(visible)
    .orderBy(
      ...(focused ? [desc(sql`${selected.postId} = ${focused.postId}`)] : []),
      desc(selected.newest),
      desc(selected.postId),
      desc(xReplyReviews.createdAt),
      desc(xReplyReviews.id),
    );
  const groups = Map.groupBy(rows, (row) => row.postId);
  return {
    history,
    pending: counts.pending,
    page,
    pages,
    groups: [...groups.values()].map((drafts) => {
      const first = drafts[0];
      return {
        postId: first.postId,
        threadId: xPostId.safeParse(first.threadId).data ?? first.postId,
        source: first.source,
        author: first.authorUsername
          ? '@' + first.authorUsername
          : (first.authorName ?? first.authorId),
        drafts,
      };
    }),
  };
}

const optionalPostId = z
  .string()
  .trim()
  .max(400)
  .transform((value, ctx) => {
    if (!value) return null;
    const postId = xPublishedReplyId(value);
    if (postId) return postId;
    ctx.addIssue({ code: 'custom', message: 'Enter an X link to the published reply.' });
    return z.NEVER;
  });
const fields = z.object({
  agentId: z.uuid(),
  reviewId: z.uuid(),
  revision: z.coerce.number().int().nonnegative(),
});
export const reviewXReplyInput = z.discriminatedUnion('operation', [
  fields.extend({ operation: z.literal('edit'), text: manualReplyDraft }),
  fields.extend({
    operation: z.literal('open'),
    text: manualReplyDraft,
    acknowledged: z.coerce.number().int().nonnegative().default(0),
  }),
  fields.extend({
    operation: z.literal('posted'),
    text: manualReplyDraft,
    url: optionalPostId,
    acknowledged: z.coerce.number().int().nonnegative().default(0),
  }),
  fields.extend({
    operation: z.literal('rejected'),
    category: z.union([replyRejectionCategory, z.literal('')]).optional(),
    note: z.string().trim().max(2000).optional(),
  }),
  fields.extend({ operation: z.literal('dismissed') }),
]);

const outcomes = {
  posted: 'An administrator posted your reply on X.',
  rejected: 'An administrator rejected your reply.',
  dismissed: 'An administrator set your reply aside without posting it.',
};
const problems = {
  conversation: 'It was the wrong conversation to join.',
  wording: 'The wording was not good enough.',
};
const staleEdit = 'This draft changed. Review the latest version and try again.';
const siblingConflict = 'A reply to this post was confirmed. Acknowledge it before continuing.';

export async function reviewXReply(actor: string, input: z.infer<typeof reviewXReplyInput>) {
  return db().transaction(async (tx) => {
    const { agentId, reviewId, operation } = input;
    if (!(await lockApprovalAgent(tx, agentId))) return { error: 'Agent not found.' };
    const [row] = await tx
      .select({
        draft: xReplyReviews,
        edited: latestEdit,
        outcome: xReplyReviewOutcomes,
      })
      .from(xReplyReviews)
      .leftJoin(xReplyReviewOutcomes, outcomeJoin)
      .where(and(scope(agentId), eq(xReplyReviews.id, reviewId)));
    if (!row) return { error: 'Draft not found.' };
    const { draft, edited, outcome } = row;
    const text = edited ?? draft.originalDraft;
    const publishedPostId = operation === 'posted' ? input.url : null;
    const finalText = operation === 'posted' ? input.text : null;
    const category = operation === 'rejected' ? input.category || null : null;
    const note = operation === 'rejected' ? input.note || null : null;
    if (outcome) {
      if (
        outcome.status === operation &&
        outcome.finalText === finalText &&
        outcome.publishedPostId === publishedPostId &&
        outcome.category === category &&
        outcome.note === note
      )
        return { message: 'Review saved.' };
      return { error: 'This draft already has a review outcome.' };
    }

    if (operation === 'open' || operation === 'posted') {
      const [siblings] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(xReplyReviews)
        .innerJoin(xReplyReviewOutcomes, outcomeJoin)
        .where(
          and(
            scope(agentId),
            eq(xReplyReviews.postId, draft.postId),
            ne(xReplyReviews.id, reviewId),
            eq(xReplyReviewOutcomes.status, 'posted'),
          ),
        );
      if (siblings.count !== input.acknowledged) return { error: siblingConflict };
    }

    if (operation === 'edit' || operation === 'open') {
      if (input.revision !== draft.revision && input.text !== text) return { error: staleEdit };
      const changed = input.text !== text;
      const opening = operation === 'open';
      if (changed || opening) {
        const revision = changed ? draft.revision + 1 : draft.revision;
        if (changed)
          await tx.insert(xReplyReviewEdits).values({
            reviewId,
            revision,
            body: input.text,
            actor,
          });
        await tx
          .update(xReplyReviews)
          .set({
            revision,
            ...(opening ? { openedAt: new Date(), openedBy: actor, openedText: input.text } : {}),
          })
          .where(eq(xReplyReviews.id, reviewId));
      }
      return opening
        ? { message: 'Opened on X.', href: xReplyComposer(draft.postId, input.text) }
        : { message: 'Edit saved.' };
    }
    if (input.revision !== draft.revision) return { error: staleEdit };
    if (publishedPostId === draft.postId)
      return { error: 'Enter the published reply URL, not the source post URL.' };
    if (
      publishedPostId &&
      (
        await tx
          .select({ id: xReplyReviewOutcomes.reviewId })
          .from(xReplyReviewOutcomes)
          .where(
            and(
              eq(xReplyReviewOutcomes.agentId, agentId),
              eq(xReplyReviewOutcomes.publishedPostId, publishedPostId),
            ),
          )
      ).length
    ) {
      return { error: 'This published reply is already attached to a draft.' };
    }
    await tx.insert(xReplyReviewOutcomes).values({
      reviewId,
      agentId,
      status: operation,
      category,
      note,
      finalText,
      publishedPostId,
      actor,
    });
    await postToMission(tx, agentId, {
      key: `x.reply-review:${reviewId}`,
      source: 'administrator',
      type: 'x reply review',
      body: JSON.stringify({
        postId: draft.postId,
        outcome: outcomes[operation],
        yourDraft: draft.originalDraft,
        postedText: finalText && finalText !== draft.originalDraft ? finalText : undefined,
        publishedPostId: publishedPostId ?? undefined,
        problem: category ? problems[category] : undefined,
        note: note ?? undefined,
      }),
    });
    await tx
      .insert(audit)
      .values({ actor, action: 'X reply review ' + operation + ' (' + reviewId + ')' });
    return { message: 'Review saved.' };
  });
}
