import type { FormValues } from '@/lib/form-values';

/** The written parts of a brief, in the order they read, under the names the administrator sees. */
export const briefTexts = [
  {
    name: 'mission',
    label: 'Mission',
    maxLength: 2000,
    hint: 'The result you want, in a few sentences.',
    placeholder: 'Help customers resolve billing questions, so they rarely need to write twice.',
  },
  {
    name: 'instructions',
    label: 'How it works',
    maxLength: 12_000,
    hint: 'The steps, what it must never do, and when to bring in a person.',
    placeholder:
      'Check the help centre before you answer.\nNever promise a refund. Hand those to a person.',
  },
  {
    name: 'personality',
    label: 'Voice',
    maxLength: 12_000,
    hint: 'How it sounds. An example sentence helps most.',
    placeholder: 'Warm, direct and brief. Uses first names and skips the small talk.',
  },
  {
    name: 'engagementCriteria',
    label: 'Who to answer',
    maxLength: 12_000,
    hint: 'What deserves an answer, and what to leave alone.',
    placeholder: 'Answer: people asking how something works.\nSkip: jokes, arguments, recruiters.',
  },
] as const;
export type BriefText = (typeof briefTexts)[number]['name'];

/** The whole brief as its form sends it. Saving one part sends the others back unchanged. */
export function briefValues(
  config: Record<BriefText | 'name' | 'role', string> & { timeZone?: string },
): FormValues {
  return [
    ['name', config.name],
    ['role', config.role],
    ...briefTexts.map(({ name }): [string, string] => [name, config[name]]),
    ...(config.timeZone ? ([['timeZone', config.timeZone]] satisfies FormValues) : []),
  ];
}
