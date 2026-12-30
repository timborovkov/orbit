import { expect, test } from 'bun:test';

import { parseDoNotContact } from '@/lib/policy/do-not-contact';
import { emailOptOut, newEmailText, senderAuthentication } from '@/lib/runtime/email/opt-out';

test.each([
  ['Re: Hello', 'STOP'],
  ['Re: Hello', 'Hi Sarah,\n\nPlease stop emailing me.\n\nThanks,\nDana'],
  ['Re: Hello', 'Please do not contact me again.'],
  ['Re: Hello', 'Don’t email us anymore.'],
  ['Re: Hello', 'Could you remove me from your mailing list?'],
  ['Re: Hello', 'I would like to unsubscribe.'],
  ['Re: Hello', 'No further emails please.'],
  ['Re: Hello', 'Hi,\nunsubscribe\nDana'],
  ['unsubscribe', ''],
  ['Re: Hello', 'Stop writing\nto me.'],
  ['Re: Hello', 'Can you stop emailing me?'],
])('an email that asks to stop is an opt-out: %s / %s', (subject, body) => {
  expect(emailOptOut(subject, body)).toBe(true);
});

test.each([
  ['Re: Hello', 'Sounds good, talk on Monday.'],
  ['Re: Hello', 'Please do not contact me until Monday.'],
  ['Re: Hello', 'Do not email me about invoices, call instead.'],
  ['Re: Hello', 'We can’t stop thinking about this product. Great work!'],
  ['Newsletter', 'Our news.\n\nTo unsubscribe, click here.'],
  [
    'Re: Hello',
    'Yes, let’s do it.\n\nOn Mon, 5 Jan 2026, Sarah wrote:\n> Reply STOP to unsubscribe me',
  ],
  ['Re: Hello', 'Fine.\n\nOn Mon, 5 Jan 2026 at 10:00, Sarah\n<s@example.test> wrote:\nSTOP'],
  ['How do I unsubscribe a customer?', 'We want to remove a customer from our list.'],
  ['Re: Hello', 'Our users complain: why don’t you stop emailing them?'],
])('an ordinary email is not an opt-out: %s / %s', (subject, body) => {
  expect(emailOptOut(subject, body)).toBe(false);
});

test('quoted history is not part of the new text', () => {
  expect(newEmailText('Yes.\n\n-----Original Message-----\nSTOP')).toBe('Yes.');
});

test('a sender fails only when the receiving server says so', () => {
  expect(senderAuthentication('mx.test; spf=pass; dkim=pass; dmarc=pass')).toBe('pass');
  expect(senderAuthentication('mx.test; spf=pass; dkim=none; dmarc=fail')).toBe('fail');
  expect(senderAuthentication('mx.test; spf=softfail; dkim=none')).toBe('fail');
  expect(senderAuthentication('mx.test; spf=pass; dkim=fail')).toBeNull();
  expect(senderAuthentication(undefined)).toBeNull();
});

test.each([
  ['Dana@Example.test', 'dana@example.test'],
  ['@Dana', 'x:@dana'],
  ['https://x.com/Dana/status/1', null],
  ['https://x.com/Dana', 'x:@dana'],
  ['x:123', 'x:123'],
  ['u/Some-One', 'reddit:@some-one'],
  ['https://www.reddit.com/user/Some-One/', 'reddit:@some-one'],
  ['r/webdev', null],
  ['Dana', null],
])('the list takes %s as %s', (value, recipient) => {
  const parsed = parseDoNotContact(value);
  if (recipient) expect(parsed).toEqual({ recipient });
  else expect(parsed).toHaveProperty('error');
});
