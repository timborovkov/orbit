import { z } from 'zod';

import { xPostId } from '@/lib/runtime/x/reply-input';

export const manualXReplyMessage =
  'Saved for manual X reply review. An administrator posts replies by hand and the outcome reaches you.';

export const replyRejectionCategory = z.enum(['conversation', 'wording']);
export type ReplyRejectionCategory = z.infer<typeof replyRejectionCategory>;
export type ReplyReviewOutcome = 'posted' | 'rejected' | 'dismissed';
export type ReplyFeedbackKind = 'posted' | 'edited' | ReplyRejectionCategory;

export const manualReplyDraft = z.string().trim().min(1).max(25_000);

export function xReplyComposer(postId: string, text: string) {
  const query = new URLSearchParams({ in_reply_to: xPostId.parse(postId), text });
  return 'https://x.com/intent/tweet?' + query.toString();
}

export function xPublishedReplyId(value: string) {
  const url = URL.parse(value);
  if (
    url?.protocol !== 'https:' ||
    !['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com'].includes(url.host) ||
    url.username ||
    url.password
  )
    return undefined;
  const match = /^\/(?:[a-z0-9_]+|i\/web)\/status\/([0-9]+)\/?$/i.exec(url.pathname);
  return xPostId.safeParse(match?.[1]).data;
}

export const xReplyReviewUrl = (agentId: string) => '/agents/' + agentId + '?tab=x-reply-review';
