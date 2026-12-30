'use client';

import { type ReactNode, useState } from 'react';

import { useHydrated } from '@/app/use-hydrated';
import { type SaveAction, useSave } from '@/app/use-save';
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
import { Button } from '@/components/ui/button';
import type { FormValues } from '@/lib/form-values';

/** One change that needs no form. What went wrong is said beside it. */
export function SaveButton({
  action,
  values,
  label,
  confirm,
}: {
  action: SaveAction;
  values: FormValues;
  label: string;
  /** What is lost, for a change that cannot be undone. */
  confirm?: ReactNode;
}) {
  const hydrated = useHydrated();
  const [asking, setAsking] = useState(false);
  const { pending, answer, save } = useSave();
  const run = () => {
    save(action, values);
  };
  return (
    <div className="save-button">
      <Button
        type="button"
        size="sm"
        variant={confirm ? 'destructive' : 'outline'}
        disabled={pending || !hydrated}
        onClick={() => {
          if (confirm) setAsking(true);
          else run();
        }}
      >
        {pending ? 'Working…' : label}
      </Button>
      {answer && (
        <p
          role={answer.refused ? 'alert' : 'status'}
          className="ability-answer"
          data-refused={answer.refused || undefined}
        >
          {answer.text}
        </p>
      )}
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{label}?</AlertDialogTitle>
            <AlertDialogDescription>{confirm}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={run}>
              {label}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
