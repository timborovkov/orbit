'use client';

import { useState } from 'react';

import { setAgentLifecycle } from '@/actions/lifecycle';
import { useAction } from '@/app/use-action';
import { useHydrated } from '@/app/use-hydrated';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { SettingRow } from '@/components/setting-row';
import { useToast } from '@/components/ui/toast';
import type { LifecycleState } from '@/lib/lifecycle';

/** Stops the agent for good, or lets a stopped one practise again. */
export function AgentStopRow({
  agentId,
  name,
  lifecycle,
}: {
  agentId: string;
  name: string;
  lifecycle: LifecycleState;
}) {
  const hydrated = useHydrated();
  const { toast } = useToast();
  const [pending, run] = useAction();
  const [asking, setAsking] = useState(false);
  if (lifecycle === 'stopped')
    return (
      <SettingRow
        label={`Start ${name} again`}
        value="It is stopped. It starts in practice, where nothing leaves Orbit"
        disabled={!hydrated || pending}
        onClick={() => {
          run(setAgentLifecycle, { agentId, lifecycle: 'shadow' });
        }}
      />
    );
  return (
    <>
      <SettingRow
        label={`Stop ${name}`}
        value="Cancels waiting work. Everything it knows stays"
        disabled={!hydrated}
        onClick={() => {
          setAsking(true);
        }}
      />
      <ConfirmDialog
        open={asking}
        title={`Stop ${name}?`}
        description="Work that is waiting is cancelled. To hold it for a while instead, pause it at the top of the page."
        confirmLabel="Stop"
        pendingLabel="Stopping…"
        onClose={() => {
          setAsking(false);
        }}
        onConfirm={async () => {
          const form = new FormData();
          form.set('agentId', agentId);
          form.set('lifecycle', 'stopped');
          try {
            const result = await setAgentLifecycle(form);
            if (result.error) toast(result.error, { variant: 'error' });
            else toast(`${name} is stopped`);
          } catch {
            toast('Unable to stop it. Try again.', { variant: 'error' });
          }
        }}
      />
    </>
  );
}
