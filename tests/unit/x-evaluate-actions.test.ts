import { expect, test } from 'bun:test';

import { proposalTypes } from '@/lib/policy/scopes';
import { channelProposalTypes } from '@/lib/runtime/channels/registry';
import { xEvaluateActionTypes } from '@/lib/runtime/x/evaluate-actions';
import { X_REPLY_ACTION } from '@/lib/runtime/x/reply-input';

test('X keeps discovery actions but requires the reply grant for mentions', () => {
  expect(xEvaluateActionTypes(undefined, [])).toEqual(proposalTypes);
  expect(xEvaluateActionTypes('mention', [])).toEqual([]);
  expect(xEvaluateActionTypes('mention', [X_REPLY_ACTION])).toEqual([X_REPLY_ACTION]);
});

test('a second publication adapter keeps its own mention actions', () => {
  expect(
    channelProposalTypes(
      {
        id: 'fixture',
        label: 'Fixture',
        publication: { actionType: 'fixture.post', validateDraft: () => true, instruction: 'Post' },
        run: { mode: 'evaluate', stages: ['evaluator', 'main'], proposalTypes: ['fixture.reply'] },
      },
      'mention',
      [],
    ),
  ).toEqual(['fixture.reply']);
});
