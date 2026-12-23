'use client';

import { useState, useTransition } from 'react';

import { Check, ChevronDown } from 'lucide-react';

import { setAgentLifecycle } from '@/actions/lifecycle';
import { useHydrated } from '@/app/use-hydrated';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useToast } from '@/components/ui/toast';
import {
  lifecycleDescriptions,
  lifecycleLabels,
  lifecycleSchema,
  type LifecycleState,
} from '@/lib/lifecycle';

const states: readonly LifecycleState[] = ['shadow', 'live', 'paused', 'stopped'];

/** What starts sending or throws waiting work away is asked about first. */
const questions: Partial<
  Record<LifecycleState, { title: (name: string) => string; text: string; confirm: string }>
> = {
  live: {
    title: (name) => `Let ${name} go live?`,
    text: 'It starts sending where you allowed it to, and still asks first where you said so. You can pause it at any time.',
    confirm: 'Go live',
  },
  stopped: {
    title: (name) => `Stop ${name}?`,
    text: 'Work that is waiting is cancelled. To hold it for a while instead, pause it.',
    confirm: 'Stop',
  },
};

/** What the agent is allowed to do right now, and the one place to change it. */
export function AgentStatusMenu({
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
  const [asking, setAsking] = useState<LifecycleState | null>(null);
  const [refusal, setRefusal] = useState<string>();
  const [pending, startTransition] = useTransition();
  const question = asking && questions[asking];

  function change(to: LifecycleState) {
    const form = new FormData();
    form.set('agentId', agentId);
    form.set('lifecycle', to);
    startTransition(async () => {
      setRefusal(undefined);
      try {
        const result = await setAgentLifecycle(form);
        if (!result.error) {
          startTransition(() => {
            setAsking(null);
          });
          toast(`${name}: ${lifecycleLabels[to]}`);
          return;
        }
        if (questions[to]) setRefusal(result.error);
        else toast(result.error, { variant: 'error' });
      } catch {
        const lost = 'Unable to save. Check your connection and try again.';
        if (questions[to]) setRefusal(lost);
        else toast(lost, { variant: 'error' });
      }
    });
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          className="status-button"
          disabled={!hydrated || pending}
          aria-label={`Status: ${lifecycleLabels[lifecycle]}. Change it`}
        >
          <span className="status-dot" data-state={lifecycle} aria-hidden="true" />
          {lifecycleLabels[lifecycle]}
          <ChevronDown size={14} aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="library-menu status-menu">
          <DropdownMenuRadioGroup
            value={lifecycle}
            onValueChange={(value) => {
              const to = lifecycleSchema.parse(value);
              if (to === lifecycle) return;
              setRefusal(undefined);
              if (questions[to]) setAsking(to);
              else change(to);
            }}
          >
            {states.map((state) => (
              <DropdownMenuRadioItem key={state} value={state} className="status-choice">
                <span className="status-dot" data-state={state} aria-hidden="true" />
                <span>
                  <strong>{lifecycleLabels[state]}</strong>
                  <small>{lifecycleDescriptions[state]}</small>
                </span>
                {state === lifecycle && <Check size={16} aria-hidden="true" />}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog
        open={Boolean(question)}
        onOpenChange={(open) => {
          if (!open && !pending) setAsking(null);
        }}
      >
        {question && (
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{question.title(name)}</AlertDialogTitle>
              <AlertDialogDescription>{question.text}</AlertDialogDescription>
            </AlertDialogHeader>
            {refusal && (
              <p role="alert" className="form-error">
                {refusal}
              </p>
            )}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
              <Button
                type="button"
                variant={asking === 'stopped' ? 'destructive' : 'default'}
                disabled={pending}
                onClick={() => {
                  if (asking) change(asking);
                }}
              >
                {pending ? 'Changing…' : question.confirm}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        )}
      </AlertDialog>
    </>
  );
}
