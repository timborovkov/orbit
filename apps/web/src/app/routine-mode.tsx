'use client';

import { useId, useOptimistic, useState, useTransition } from 'react';

import { saveRoutine } from '@/actions/routines';
import { type FormValues, withChanges } from '@/app/routine-values';
import { useHydrated } from '@/app/use-hydrated';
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
  const name = useId();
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
      <fieldset disabled={!hydrated || pending}>
        <legend className="sr-only">{title}</legend>
        {options.map((option) => (
          <label key={option.value}>
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={shown === option.value}
              onChange={() => {
                if (option.value === 'auto') setConfirming(true);
                else choose(option);
              }}
            />
            {option.label}
          </label>
        ))}
      </fieldset>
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
