'use client';

import { useState, useTransition } from 'react';

import { dismissIntroductionProposal } from '@/actions/introductions';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';

export function DismissIntroductionButton({ introductionId }: { introductionId: string }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();

  function dismiss() {
    startTransition(async () => {
      setError(undefined);
      const form = new FormData();
      form.set('introductionId', introductionId);
      try {
        const result = await dismissIntroductionProposal(form);
        if (result.error) setError(result.error);
        else setOpen(false);
      } catch {
        setError('Unable to dismiss this proposal. Try again.');
      }
    });
  }

  return (
    <AlertDialog
      open={open}
      onOpenChange={(value) => {
        if (pending) return;
        setError(undefined);
        setOpen(value);
      }}
    >
      <AlertDialogTrigger asChild>
        <Button variant="outline">Dismiss proposal</Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Dismiss this proposal?</AlertDialogTitle>
          <AlertDialogDescription>
            This closes consent and approval and blocks any pending send. The proposal and its
            history stay visible.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <Button type="button" variant="destructive" disabled={pending} onClick={dismiss}>
            {pending ? 'Dismissing…' : 'Dismiss proposal'}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
