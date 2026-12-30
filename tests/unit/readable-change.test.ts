import { expect, test } from 'bun:test';

import { readableChange } from '@/lib/readable-change';

const agent = '00000000-0000-4000-a000-000000000001';
const other = '11111111-0000-4000-a000-000000000009';
const read = (record: string) => readableChange(record, new Map([[agent, 'John']]));

test('changes name agents and leave ids, versions of records and internal words out', () => {
  expect(read(`Granted knowledge library ${other} access for agent ${agent}`)).toBe(
    'Granted knowledge library access for John',
  );
  expect(read('Created shadow agent: Ada (workspace tools v1, template support v2)')).toBe(
    'Created the agent Ada',
  );
  expect(read('Changed John lifecycle to active')).toBe('Set John to Live');
  expect(read('Saved configuration v3 for John')).toBe('Saved version 3 of John');
  expect(read('Updated MCP connection docs')).toBe('Updated the connected tools docs');
  expect(read(`Updated skill attachments for agent ${agent} (2 selected)`)).toBe(
    'Updated skills for John (2 selected)',
  );
  expect(read('people.contact.add')).toBe('Added a way to reach someone');
});

test('a change without a plainer form is shown as it was recorded', () => {
  expect(read('Revoked API token Laptop')).toBe('Revoked API token Laptop');
});
