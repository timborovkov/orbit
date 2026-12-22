'use client';

import { useOptimistic, useState, useTransition } from 'react';

import { saveRoutine } from '@/actions/routines';
import { useHydrated } from '@/app/use-hydrated';
import { Segment } from '@/components/segment';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useToast } from '@/components/ui/toast';
import { type FormValues, withChanges } from '@/lib/form-values';
import type { ActivityMode } from '@/lib/routine-permissions';

export type ModeOption = { value: ActivityMode; label: string; hint: string };

function useRoutineSave(values: FormValues, title: string) {
  const { toast } = useToast();
  const [pending, startTransition] = useTransition();
  function save(choice: ActivityMode, done: string, started?: () => void) {
    startTransition(async () => {
      started?.();
      const form = withChanges(values, ['choice']);
      form.set('choice', choice);
      form.set('chosen', 'on');
      try {
        const result = await saveRoutine(form);
        if (result.error) toast(result.error, { variant: 'error' });
        else toast(result.notice ?? `${title}: ${done}`);
      } catch {
        toast('Unable to save. Check your connection and try again.', { variant: 'error' });
      }
    });
  }
  return [pending, save] as const;
}

/** How much a routine may do. Choosing saves it, and letting it act alone is confirmed first. */
export function RoutineMode({
  title,
  choice,
  options,
  values,
}: {
  title: string;
  choice: ActivityMode;
  options: ModeOption[];
  values: FormValues;
}) {
  const hydrated = useHydrated();
  const [confirming, setConfirming] = useState(false);
  const [pending, save] = useRoutineSave(values, title);
  const [shown, show] = useOptimistic(choice);
  const current = options.find((option) => option.value === shown);

  function choose(option: ModeOption) {
    save(option.value, option.label.toLowerCase(), () => {
      show(option.value);
    });
  }

  return (
    <div className="routine-mode">
      <Segment
        label={title}
        value={shown}
        options={options}
        disabled={!hydrated || pending}
        onChange={(value) => {
          const option = options.find((candidate) => candidate.value === value);
          if (value === 'auto') setConfirming(true);
          else if (option) choose(option);
        }}
      />
      <p className="muted" aria-live="polite">
        {current?.hint}
      </p>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{title} without asking you?</AlertDialogTitle>
            <AlertDialogDescription>
              {options.find((option) => option.value === 'auto')?.hint} You can change this back at
              any time.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const auto = options.find((option) => option.value === 'auto');
                if (auto) choose(auto);
              }}
            >
              Let it work by itself
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
