'use client';

import { type ReactNode, useId, useOptimistic, useTransition } from 'react';

import { useHydrated } from '@/app/use-hydrated';
import { Switch } from '@/components/ui/switch';
import { useToast } from '@/components/ui/toast';

/** One thing that is on or off. Flipping the switch saves it. */
export function SettingSwitch({
  action,
  fields,
  enabled,
  title,
  description,
  disabled = false,
  badge,
  children,
}: {
  action: (form: FormData) => Promise<{ error?: string; message?: string }>;
  /** Submitted with the new value, which travels as `enabled`. */
  fields: Record<string, string>;
  enabled: boolean;
  title: string;
  description: ReactNode;
  disabled?: boolean;
  /** Beside the title and not part of its accessible name. */
  badge?: ReactNode;
  children?: ReactNode;
}) {
  const id = useId();
  const hydrated = useHydrated();
  const { toast } = useToast();
  const [pending, startTransition] = useTransition();
  const [shown, show] = useOptimistic(enabled);

  function save(next: boolean) {
    startTransition(async () => {
      show(next);
      const form = new FormData();
      for (const [name, value] of Object.entries(fields)) form.set(name, value);
      form.set('enabled', String(next));
      try {
        const result = await action(form);
        if (result.error) toast(result.error, { variant: 'error' });
        else toast(`${title}: ${next ? 'on' : 'off'}`);
      } catch {
        toast('Unable to save. Check your connection and try again.', { variant: 'error' });
      }
    });
  }

  return (
    <div className="setting-switch">
      <div>
        <div className="badged-title">
          <label htmlFor={id}>{title}</label>
          {badge}
        </div>
        <p id={`${id}-description`} className="muted">
          {description}
        </p>
        {children}
      </div>
      <Switch
        id={id}
        checked={shown}
        onCheckedChange={save}
        disabled={disabled || pending || !hydrated}
        aria-describedby={`${id}-description`}
      />
    </div>
  );
}
