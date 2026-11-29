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
