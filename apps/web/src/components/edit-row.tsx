'use client';

import type { ReactNode } from 'react';

import { useHydrated } from '@/app/use-hydrated';
import { EditPanel, type EditPanelProps } from '@/components/edit-panel';
import { SettingRow } from '@/components/setting-row';

/** A setting as a row of plain words that opens a panel with only its own controls. */
export function EditRow({
  id,
  label,
  value,
  unset,
  problem,
  icon,
  title = label,
  ...panel
}: Omit<EditPanelProps, 'title' | 'trigger' | 'open' | 'onOpenChange'> & {
  /** The anchor other pages link to. */
  id?: string;
  label: string;
  /** What is true now, in words. */
  value: ReactNode;
  unset?: boolean;
  problem?: boolean;
  icon?: ReactNode;
  /** The panel's own title, where the label is too short for it. */
  title?: string;
}) {
  const hydrated = useHydrated();
  return (
    <EditPanel
      {...panel}
      title={title}
      trigger={<SettingRow {...{ id, label, value, unset, problem, icon }} disabled={!hydrated} />}
    />
  );
}
