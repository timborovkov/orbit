import { z } from 'zod';

export const X_POST_ACTION = 'x.post';
export const xOriginalPost = z
  .string()
  .trim()
  .min(1)
  .max(280)
  .refine((text) => !/[＠@]/u.test(text));

export const xPublishingSettings = z.object({
  mentionsEnabled: z.boolean(),
  postAutomatic: z.boolean(),
  postIntervalHours: z.number().int().min(6).max(168).nullable(),
  postPublicMaterial: z.string().trim().max(4000),
});
