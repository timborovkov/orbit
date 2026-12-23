import { expect, test } from 'bun:test';

import { activityFeed } from '@/lib/activity-feed';
import type { SessionLogCall, SessionLogEntry } from '@/lib/server/session-queries';

const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 9, minute)).toISOString();
const call = (tool: string, input: object, over: Partial<SessionLogCall> = {}): SessionLogCall => ({
  position: 0,
  tool,
  input: JSON.stringify(input),
  status: 'done',
  result: '{}',
  failed: false,
  sources: [],
  action: null,
  ...over,
});
const turn = (seq: number, text: string, calls: SessionLogCall[]): SessionLogEntry => ({
  seq,
  at: at(seq),
  kind: 'assistant',
  version: 1,
  text,
  calls: calls.map((one, position) => ({ ...one, position })),
  proposals: [],
});
const feed = (entries: SessionLogEntry[]) =>
  activityFeed(entries, {
    agentName: 'Sarah',
    names: new Map([['x:12001', '@ops_lead']]),
    eventLinks: () => [],
    actionLinks: () => [],
  });

test('what reached the agent and what it did for somebody stand alone, newest first', () => {
  const items = feed([
    {
      seq: 1,
      at: at(1),
      kind: 'events',
      events: [
        {
          id: 'mail',
          at: at(1),
          source: 'external',
          type: 'email.received',
          from: 'ana@example.test',
          subject: 'Invoices',
          body: 'Where are they?',
        },
      ],
    },
    turn(2, 'She needs a pointer.', [
      call('search_knowledge', { query: 'invoices' }),
      call(
        'x_reply',
        { text: 'Under Billing.', reason: 'She asked.' },
        {
          action: {
            id: 'a',
            type: 'x.reply',
            recipients: ['x:12001'],
            payload: { draft: 'Under Billing.' },
            decision: 'needs-approval',
            reasons: ['An administrator must review this proposal.'],
            review: 'pending',
            delivery: null,
            deliveryReason: null,
            deliveredId: null,
          },
        },
      ),
    ]),
  ]);
  expect(items.map(({ title }) => title)).toEqual([
    'Reply to @ops_lead on X',
    'Searched its knowledge',
    'ana@example.test wrote an email',
  ]);
  expect(items[0]).toMatchObject({
    text: 'Under Billing.',
    why: 'She asked.',
    outcome: { label: 'Waiting for approval', tone: 'attention' },
    notes: [],
    anchor: 'log-2',
  });
  // One entry gives several lines, and a link to it lands on the act.
  expect(items[1].turns?.[0].anchor).toBeUndefined();
  expect(items[2]).toMatchObject({ text: 'Invoices\n\nWhere are they?', anchor: 'log-1' });
});

test('steps nobody needs are one line, with every step and its data inside', () => {
  const search = call('web_search', { query: 'crm' });
  const [work, ...rest] = feed([
    turn(1, '', [call('update_plan', { plan: 'Find founders' })]),
    turn(2, 'Nothing new.', [
      search,
      search,
      call('mcp_Notes_search_a1b2c3d4', {}, { failed: true }),
    ]),
  ]);
  expect(rest).toEqual([]);
  expect(work.title).toBe('Updated its plan, searched the web 2 times, used Notes search');
  expect(work.text).toBe('Nothing new.');
  expect(work.turns?.map(({ anchor }) => anchor)).toEqual(['log-1', 'log-2']);
  expect(work.turns?.[1].steps.map(({ title, failed }) => [title, failed])).toEqual([
    ['Searched the web: crm', false],
    ['Searched the web: crm', false],
    ['Used Notes search', true],
  ]);
  expect(work.turns?.[1].steps[0].details[0]).toEqual({ label: 'Asked for', text: search.input });
});

test('a proposal Orbit refused says so and why', () => {
  const [item] = feed([
    turn(1, '', [
      call('x_post', { text: 'Hello' }, { failed: true, result: '{"error":"Too many posts."}' }),
    ]),
  ]);
  expect(item).toMatchObject({
    title: 'Post on X',
    text: 'Hello',
    outcome: { label: 'Not sent', tone: 'problem' },
    notes: ['Too many posts.'],
  });
});

test('results of the agent’s own work are not shown as somebody writing', () => {
  const [item, ...others] = feed([
    {
      seq: 1,
      at: at(1),
      kind: 'events',
      events: ['delegate.finished', 'delegate.failed', 'web.crawl', 'treg.result'].map((type) => ({
        id: type,
        at: at(1),
        source: 'external' as const,
        body: '',
        type,
      })),
    },
  ]);
  expect(others).toEqual([]);
  expect(JSON.stringify(item)).toContain('Got the report of a side task');
  expect(JSON.stringify(item)).not.toContain('Somebody');
});
