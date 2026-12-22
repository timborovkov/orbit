import { describe, expect, test } from 'bun:test';

import { playgroundEffectiveConfigurationId } from '../../apps/web/src/lib/runtime/playground-ui';

describe('playground configuration selection', () => {
  test('uses an explicit override until the current configuration changes', () => {
    expect(
      playgroundEffectiveConfigurationId(
        { baseId: 'current-v1', overrideId: 'old-version' },
        'current-v1',
      ),
    ).toBe('old-version');
    expect(
      playgroundEffectiveConfigurationId(
        { baseId: 'current-v1', overrideId: 'old-version' },
        'current-v2',
      ),
    ).toBe('current-v2');
    expect(
      playgroundEffectiveConfigurationId({ baseId: 'current-v2', overrideId: null }, 'current-v2'),
    ).toBe('current-v2');
  });
});
