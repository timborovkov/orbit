import { expect, test } from 'bun:test';

import { readableEvent } from '@/lib/readable-event';

test('an event from X reads as its text and author, and anything else stays as it is', () => {
  const body = JSON.stringify({ postId: '1', author: { id: '2', username: 'sam' }, text: 'Hi' });
  expect(readableEvent({ source: 'external', body })).toEqual({ body: 'Hi', from: '@sam' });
  const message = JSON.stringify({ messageId: 'm', from: { username: 'ana' }, text: 'Hello' });
  expect(readableEvent({ source: 'external', body: message })).toEqual({
    body: 'Hello',
    from: '@ana',
  });
  for (const other of ['{"a":1}', '{not json', 'From: sam@example.test'])
    expect(readableEvent({ source: 'external', body: other })).toEqual({ body: other });
  expect(readableEvent({ source: 'administrator', body })).toEqual({ body });
  expect(
    readableEvent({
      source: 'orbit',
      body: 'x.reply, action 5f8b9a52-1111-4222-8333-944455556666. Approved.',
    }),
  ).toEqual({ body: 'Approved.' });
});
