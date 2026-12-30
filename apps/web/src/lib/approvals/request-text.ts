import { INTRODUCTION_REVIEW } from '@/lib/runtime/introductions/types';
import { EMAIL_INTRODUCTION_ACTION } from '@/lib/runtime/outbound/types';
import { X_POST_ACTION } from '@/lib/runtime/x/publication-input';
import { X_REPLY_ACTION } from '@/lib/runtime/x/reply-input';
import type { ApprovalItem } from '@/lib/server/approval-queries';

/** What the agent asks to do, written to follow "wants to". */
const actions: Record<string, { ask: string; to?: string }> = {
  reply: { ask: 'reply', to: 'to' },
  [X_REPLY_ACTION]: { ask: 'reply on X', to: 'to' },
  'x_dm.reply': { ask: 'answer a direct message on X', to: 'from' },
  [X_POST_ACTION]: { ask: 'post on X' },
  'x.follow': { ask: 'follow', to: '' },
  'x.unfollow': { ask: 'unfollow', to: '' },
  like: { ask: 'like a post', to: 'by' },
  repost: { ask: 'repost a post', to: 'by' },
  follow: { ask: 'follow', to: '' },
  bookmark: { ask: 'bookmark a post', to: 'by' },
  introduce: { ask: 'introduce', to: '' },
  escalate: { ask: 'hand this over to a person', to: 'about' },
  'email.send': { ask: 'send an email', to: 'to' },
  [INTRODUCTION_REVIEW]: { ask: 'introduce', to: '' },
  [EMAIL_INTRODUCTION_ACTION]: { ask: 'introduce by email', to: '' },
};

/** Actions that carry no message, so an empty draft is not worth showing. */
const withoutMessage = new Set(['like', 'repost', 'follow', 'bookmark', 'escalate']);

export const hasMessage = (actionType: string, draft: string | null) =>
  actionType !== 'x.follow' &&
  actionType !== 'x.unfollow' &&
  (Boolean(draft?.trim()) || !withoutMessage.has(actionType));

/** Actions that bring two people together. */
const introductions = new Set(['introduce', INTRODUCTION_REVIEW, EMAIL_INTRODUCTION_ACTION]);

/** An X id or a record id says nothing to a person. */
const unreadable = /^(x:\d+|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;
const names = new Intl.ListFormat('en', { type: 'conjunction' });

export function requestText({
  actionType,
  recipients,
  author,
  authorId,
  introduces,
}: {
  actionType: string;
  recipients: string[];
  /** Who wrote the post that started the work. Reads better than the platform's own id. */
  author?: string | null;
  /** The recipient that this author is. The agent can also write to somebody else. */
  authorId?: string | null;
  /** The two people an introduction is between. */
  introduces?: string[] | null;
}): string {
  const action = actions[actionType];
  if (!action) return `use ${actionType}`;
  const known = recipients.filter((recipient) => !unreadable.test(recipient));
  const introducing = introductions.has(actionType);
  // The author of the post is only one side of an introduction.
  if (introducing && !introduces && author && known.length < 2)
    return `${action.ask} ${author} to someone`;
  const toAuthor =
    author &&
    (recipients.length
      ? recipients.every((recipient) => recipient === authorId)
      : action.to === 'by' || actionType === 'escalate');
  const people = toAuthor && !introducing ? author : names.format(introduces ?? known);
  if (!people) {
    if (action.to === '') return `${action.ask} someone`;
    // The post is shown next to the request, so its author would be taken for the receiver.
    if (author && action.to && recipients.length)
      return `${action.ask} ${action.to} someone other than ${author}`;
    return action.ask;
  }
  if (actionType === 'escalate') return `hand ${people} over to a person`;
  return [action.ask, action.to, people].filter(Boolean).join(' ');
}

/** What one request asks for, written to follow "wants to". */
export function describeRequest(item: ApprovalItem) {
  return requestText({
    actionType: item.tregWriteReview?.operation ?? item.actionType,
    recipients: item.recipients,
    author: item.sourcePost?.author,
    authorId: item.sourcePost?.authorId,
    introduces: item.introduces,
  });
}
