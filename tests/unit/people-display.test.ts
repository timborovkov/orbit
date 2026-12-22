import { expect, test } from 'bun:test';

import { personTitle, relevanceSnippet } from '@/lib/people-display';

test('an account known only by its number is not shown as a name', () => {
  expect(personTitle('2135401258964484170')).toBe('Someone on X');
  expect(personTitle('Ada Lovelace')).toBe('Ada Lovelace');
  expect(personTitle('2024')).toBe('2024');
});

test('relevance snippets collapse whitespace, truncate and omit blanks', () => {
  expect(relevanceSnippet('  needs\n a   quote ')).toBe('needs a quote');
  expect(relevanceSnippet('   ')).toBeNull();
  expect(relevanceSnippet(null)).toBeNull();
  const long = relevanceSnippet('word '.repeat(100));
  expect(long?.endsWith('…')).toBe(true);
  expect(Array.from(long ?? '').length).toBeLessThanOrEqual(140);
});
