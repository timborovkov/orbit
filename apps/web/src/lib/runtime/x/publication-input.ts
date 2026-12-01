import twitterText from 'twitter-text';
import { z } from 'zod';

export const X_POST_ACTION = 'x.post';
export const X_PUBLICATION_MINIMUM_HOURS = 6;
export const xPostLimit = 280;
export function xPostWeight(text: string) {
  return twitterText.parseTweet(text.trim()).weightedLength;
}

export const xOriginalPost = z
  .string()
  .trim()
  .min(1)
  .refine((text) => twitterText.parseTweet(text).valid)
  .refine((text) => !/[＠@]/u.test(text));

export const xPublishingSettings = z.object({
  mentionsEnabled: z.boolean(),
  postAutomatic: z.boolean(),
  postIntervalHours: z.number().int().min(X_PUBLICATION_MINIMUM_HOURS).max(168).nullable(),
  postPublicMaterial: z.string().trim().max(4000),
});

export const richFormats = ['repost', 'quote', 'thread', 'image', 'long'] as const;

const target = /^https:\/\/x\.com\/(?:i\/web|[A-Za-z0-9_]{1,15})\/status\/([1-9][0-9]{0,18})$/;
const imageUrl = /^https:\/\/pbs\.twimg\.com\/media\/[A-Za-z0-9_.-]+(?:\?[A-Za-z0-9_=&.-]+)?$/;

// The editable draft doubles as the review preview. Only versioned intents interpret format headers.
export function parsePublication(value: unknown, rich: boolean) {
  if (typeof value !== 'string' || value.length > 8000) return;
  const draft = value.trim();
  const [header, ...lines] = draft.split('\n');
  if (rich && header === 'Long post:') {
    const text = lines.join('\n').trim();
    if (text && !/[＠@]/u.test(text) && xPostWeight(text) <= 8000)
      return { format: 'long', text } as const;
    return;
  }
  if (rich && header === 'Thread:') {
    const segments = lines
      .join('\n')
      .trim()
      .split(/\n\s*---\s*\n/)
      .map((s) => s.trim());
    if (
      segments.length >= 2 &&
      segments.length <= 12 &&
      segments.every((s) => xOriginalPost.safeParse(s).success)
    )
      return { format: 'thread', segments } as const;
    return;
  }
  if (rich && (header === 'Repost:' || header === 'Quote:')) {
    const id = target.exec(lines.shift()?.trim() ?? '')?.[1];
    const text = lines.join('\n').trim();
    if (id && header === 'Repost:' && !text) return { format: 'repost', id } as const;
    if (id && header === 'Quote:' && xOriginalPost.safeParse(text).success)
      return { format: 'quote', id, text } as const;
    return;
  }
  if (rich && header === 'Image:') {
    const url = lines.shift()?.trim() ?? '';
    const alt = lines.shift()?.trim() ?? '';
    const text = lines.join('\n').trim();
    if (
      imageUrl.test(url) &&
      alt.length > 0 &&
      alt.length <= 1000 &&
      xOriginalPost.safeParse(text).success
    )
      return { format: 'image', url, alt, text } as const;
    return;
  }
  if (xOriginalPost.safeParse(draft).success) return { format: 'text', text: draft } as const;
}
