import { describe, expect, test } from 'bun:test';

import {
  accessSectionPanelHidden,
  playgroundEffectiveConfigurationId,
} from '../../apps/web/src/lib/runtime/playground-ui';
import { isExpiredSimulationRun } from '../../apps/web/src/lib/runtime/simulation-watch';

describe('access section panel visibility', () => {
  test('keeps inactive panels mounted via hidden rather than unmounting', () => {
    expect(accessSectionPanelHidden('budgets', 'budgets')).toBe(false);
    expect(accessSectionPanelHidden('budgets', 'consent')).toBe(true);
  });
});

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

describe('run deadline', () => {
  test('treats only mid-flight running past-deadline runs as expired', () => {
    const past = new Date(Date.now() - 60_000);
    const future = new Date(Date.now() + 60_000);
    expect(isExpiredSimulationRun({ status: 'running', expiresAt: past })).toBe(true);
    expect(isExpiredSimulationRun({ status: 'queued', expiresAt: past })).toBe(false);
    expect(isExpiredSimulationRun({ status: 'awaiting_approval', expiresAt: past })).toBe(false);
    expect(isExpiredSimulationRun({ status: 'completed', expiresAt: past })).toBe(false);
    expect(isExpiredSimulationRun({ status: 'running', expiresAt: future })).toBe(false);
  });
});
