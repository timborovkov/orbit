import { z } from 'zod';

export const DM_ACTION = 'x_dm.reply';
export const DM_POLL = 'x_dm.poll';
/** An incoming message the agent has seen and not answered. */
export const DM_WAITING = 'Waiting for the agent';
export const dmMode = z.enum(['disabled', 'approval', 'automatic']);
export const dmFooter = 'Reply STOP to opt out.';
export const dmBody = z.string().trim().min(1).max(8000);
export function replyText(draft: string) {
  return draft.endsWith(dmFooter) ? draft : draft.trim() + '\n\n' + dmFooter;
}
export function dmReady(scopes: string[]) {
  return scopes.includes('dm.read') && scopes.includes('dm.write');
}

export function dmPeer(conversation: string, account: string, sender: string) {
  const ids = /^([1-9]\d{0,19})-([1-9]\d{0,19})$/.exec(conversation);
  if (!ids || BigInt(ids[1]) >= BigInt(ids[2])) return null;
  if (![ids[1], ids[2]].includes(account) || ![ids[1], ids[2]].includes(sender)) return null;
  return ids[1] === account ? ids[2] : ids[1];
}

export function dmOptOut(text: string) {
  return /^(?:please\s+)?(?:stop(?!\s+by\b)|unsubscribe|opt[ -]?out)\b|\b(?:unsubscribe|opt[ -]?out) me\b|\b(?:do not|don['’]?t|never)\s+(?:contact|message|dm|text|reply to)\s+me\b|\b(?:stop|quit)\s+(?:messaging|contacting|texting|sending)\b|\b(?:do not|don['’]?t|never)\s+(?:send|write)\s+(?:me|to me)\b|\b(?:remove|take) me (?:from|off) (?:your|this|the) (?:contact |mailing |message )?list\b|\b(?:want|wish|like) to (?:unsubscribe|opt[ -]?out)\b|\bleave me alone\b|\bno more (?:messages|dms|replies)\b/i.test(
    text.trim(),
  );
}

export function dmReviewHref(
  agentId: string,
  threadId: string | null | undefined,
  intentId: string,
) {
  const params = new URLSearchParams({ tab: 'x-dms', dmIntent: intentId });
  if (threadId) params.set('dmThread', threadId);
  return `/agents/${agentId}?${params.toString()}#dm-${intentId}`;
}
