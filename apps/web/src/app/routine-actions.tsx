'use client';

import { type FormEvent, useState } from 'react';

import { changeScheduleTime, sendMissionMessage } from '@/actions/mission';
import { useAction } from '@/app/use-action';
import { useHydrated } from '@/app/use-hydrated';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { localValue } from '@/lib/local-time';

/** Asks the agent in a message. What comes of it follows the same rules as everything else. */
export function AskRoutine({
  agentId,
  label,
  text,
}: {
  agentId: string;
  label: string;
  text: string;
}) {
  const [pending, run] = useAction();
  const hydrated = useHydrated();
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={pending || !hydrated}
      onClick={() => {
        run(sendMissionMessage, { agentId, text });
      }}
    >
      {pending ? 'Asking…' : label}
    </Button>
  );
}

/** Moves or skips a single time. How often it comes back stays as it is. */
export function ChangeScheduleTime({
  agentId,
  scheduleId,
  at,
}: {
  agentId: string;
  scheduleId: string;
  at: string;
}) {
  const [open, setOpen] = useState(false);
  const [pending, run] = useAction();
  const hydrated = useHydrated();
  const close = () => {
    setOpen(false);
  };
  function move(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = new FormData(event.currentTarget).get('time');
    if (typeof value === 'string' && value)
      run(changeScheduleTime, { agentId, scheduleId, at: new Date(value).toISOString() }, close);
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" size="sm" disabled={!hydrated}>
          Change time
        </Button>
      </DialogTrigger>
      <DialogContent className="setting-dialog" aria-describedby={undefined}>
        <DialogTitle>When should it post?</DialogTitle>
        <form onSubmit={move}>
          <fieldset disabled={pending}>
            <Field>
              <FieldLabel htmlFor="post-time">Date and time</FieldLabel>
              <Input
                id="post-time"
                name="time"
                type="datetime-local"
                required
                defaultValue={localValue(new Date(at))}
              />
            </Field>
            <p className="muted">This changes only the next time.</p>
          </fieldset>
          <div className="setting-dialog-footer">
            <Button
              type="button"
              variant="ghost"
              disabled={pending}
              onClick={() => {
                run(changeScheduleTime, { agentId, scheduleId, at: 'skip' }, close);
              }}
            >
              Skip this one
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? 'Saving…' : 'Move it'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
