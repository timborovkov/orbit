'use client';

import { useState, useTransition } from 'react';

import { type FormValues, withChanges } from '@/lib/form-values';

export type SaveAction = (
  form: FormData,
) => Promise<{ error?: string; message?: string; notice?: string }>;

/** Saves at once and keeps the answer, so a refused change is explained where it was made. */
export function useSave() {
  const [pending, startTransition] = useTransition();
  const [answer, setAnswer] = useState<{ text: string; refused: boolean }>();
  function save(action: SaveAction, values: FormValues, optimistic?: () => void) {
    startTransition(async () => {
      optimistic?.();
      setAnswer(undefined);
      try {
        const { error, notice } = await action(withChanges(values, []));
        const text = error ?? notice;
        startTransition(() => {
          setAnswer(text ? { text, refused: Boolean(error) } : undefined);
        });
      } catch {
        startTransition(() => {
          setAnswer({
            text: 'Unable to save. Check your connection and try again.',
            refused: true,
          });
        });
      }
    });
  }
  return { pending, answer, save };
}
