import { useTransition } from 'react';

import { useToast } from '@/components/ui/toast';

type Action = (form: FormData) => Promise<{ error?: string; message?: string }>;

export function useAction() {
  const { toast } = useToast();
  const [pending, startTransition] = useTransition();
  function run(action: Action, fields: Record<string, string> | FormData, done?: () => void) {
    startTransition(async () => {
      const form = fields instanceof FormData ? fields : new FormData();
      if (!(fields instanceof FormData))
        for (const [name, value] of Object.entries(fields)) form.set(name, value);
      try {
        const result = await action(form);
        if (result.error) {
          toast(result.error, { variant: 'error' });
          return;
        }
        toast(result.message ?? 'Done');
        done?.();
      } catch {
        toast('That did not work. Check your connection and try again.', { variant: 'error' });
      }
    });
  }
  return [pending, run] as const;
}
