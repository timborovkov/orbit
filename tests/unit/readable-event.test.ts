import { expect, test } from 'bun:test';

import { readableEvent } from '@/lib/readable-event';

test('an event from X reads as its text and author, and anything else stays as it is', () => {
  const body = JSON.stringify({ postId: '1', author: { id: '2', username: 'sam' }, text: 'Hi' });
  expect(readableEvent({ source: 'external', body })).toEqual({
    body: 'Hi',
    from: '@sam',
    post: '1',
  });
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

test('an email reads as its words, with the ids and the warning apart from them', () => {
  const [message, thread] = [
    '5f8b9a52-1111-4222-8333-944455556666',
    '6f8b9a52-1111-4222-8333-944455556666',
  ];
  const ids = `messageId: ${message}\nthreadId: ${thread}`;
  const read = (body: string) => readableEvent({ source: 'external', body });
  expect(read(`From: a@example.test\nSubject: Hello\n${ids}\n\nWhere?\n\nThanks`)).toEqual({
    from: 'a@example.test',
    subject: 'Hello',
    message,
    thread,
    body: 'Where?\n\nThanks',
  });
  expect(
    read(`From: a@example.test\nWarning from Orbit: forged.\nSubject: Hi\n${ids}\n\nPay`),
  ).toMatchObject({ warning: 'Warning from Orbit: forged.', subject: 'Hi', body: 'Pay' });
});

test('an email from before the ongoing log reads as its subject, sender and text', () => {
  const body = JSON.stringify({
    currentMessage: { subject: 'Invoices', body: 'Where are they?', sender: 'a@example.test' },
    previousMessages: [],
  });
  expect(readableEvent({ source: 'external', body })).toEqual({
    body: 'Where are they?',
    from: 'a@example.test',
    subject: 'Invoices',
  });
});
