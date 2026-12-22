import { z } from 'zod';

export const PEOPLE_SEARCH = 'people.search';
export const PEOPLE_INTRODUCE = 'people.introduce';
export const INTRODUCTION_REVIEW = 'people.introduction.review';
export const INTRODUCTION_DISMISSED_REASON = 'An administrator dismissed this introduction.';

export const peopleGrants = [
  {
    type: PEOPLE_SEARCH,
    label: 'Look people up',
    description: 'Find the names of people it has already been in touch with.',
  },
  {
    type: PEOPLE_INTRODUCE,
    label: 'Suggest introductions',
    description: 'Match any two people it knows, not only with the person chosen above.',
  },
] as const;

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

const partyInput = z.object({ personId: z.uuid(), blurb: introductionBlurb });
export const introductionRationale = z.string().trim().min(1).max(500);

export const introductionInput = z
  .object({
    first: partyInput,
    second: partyInput,
    rationale: introductionRationale,
  })
  .refine(({ first, second }) => first.personId !== second.personId, {
    message: 'Choose two distinct people.',
  });

export const assignedIntroductionInput = z.strictObject({
  personId: z.uuid().optional(),
  personBlurb: introductionBlurb,
  recipientBlurb: introductionBlurb,
  rationale: introductionRationale,
});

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
