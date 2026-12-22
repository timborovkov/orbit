import { z } from 'zod';

export const PEOPLE_SEARCH = 'people.search';
export const PEOPLE_INTRODUCE = 'people.introduce';
export const INTRODUCTION_REVIEW = 'people.introduction.review';
export const INTRODUCTION_DISMISSED_REASON = 'An administrator dismissed this introduction.';

export const peopleGrant = z.enum([PEOPLE_SEARCH, PEOPLE_INTRODUCE]);
export type PeopleGrant = z.infer<typeof peopleGrant>;

export const introductionDecision = z.enum(['agreed', 'declined', 'revoked']);
export type IntroductionDecision = z.infer<typeof introductionDecision>;

export const introductionBlurb = z
  .string()
  .trim()
  .min(1)
  .max(280)
  .refine(
    (value) => !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}@<>]|https?:\/\/|www\.|(?:\d[ .()+-]*){7}/iu.test(value),
    'Use one line of match context without contact details.',
  );

export const introductionRationale = z.string().trim().min(1).max(500);

export const internalPersonName = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .refine(
    (name) =>
      /\p{L}/u.test(name) && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}@<>]|https?:\/\/|www\./iu.test(name),
    'Enter a display name without contact details.',
  );

export const introductionEmailAddress = z.email().max(320);

export type IntroductionDisclosure = {
  identityId: string;
  identityRevision: number;
  sourceKind: 'email' | 'event' | 'assignment';
  sourceId: string;
  name: string;
  blurb: string;
};
