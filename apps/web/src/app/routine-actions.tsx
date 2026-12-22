'use client';

import { type FormEvent, useState, useTransition } from 'react';

import { changePlannedPostTime, checkRoutine } from '@/actions/routine-schedule';
import { previewXPost } from '@/actions/x-reply';
import { useHydrated } from '@/app/use-hydrated';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { useToast } from '@/components/ui/toast';

type Action = (form: FormData) => Promise<{ error?: string; message?: string }>;

function useAction() {
  const { toast } = useToast();
  const [pending, startTransition] = useTransition();
  function run(action: Action, fields: Record<string, string>, done?: () => void) {
    startTransition(async () => {
      const form = new FormData();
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

export function CheckNow({ agentId, routineId }: { agentId: string; routineId: string }) {
  const [pending, run] = useAction();
  const hydrated = useHydrated();
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={pending || !hydrated}
      onClick={() => {
        run(checkRoutine, { agentId, routineId });
      }}
    >
      {pending ? 'Checking…' : 'Check now'}
    </Button>
  );
}

/** Writes a post outside the plan. It waits in Approvals whatever the routine may do. */
export function DraftPost({ agentId, connectionId }: { agentId: string; connectionId: string }) {
  const [pending, run] = useAction();
  const { toast } = useToast();
  const hydrated = useHydrated();
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={pending || !hydrated}
      onClick={() => {
        run(
          async (form) => {
            const result = await previewXPost(form);
            return result.error ? result : {};
          },
          { agentId, connectionId },
          () => {
            toast('Writing a draft. It appears in Approvals and is not published.');
          },
        );
      }}
    >
      {pending ? 'Starting…' : 'Draft one now'}
    </Button>
  );
}

/** A local date and time as `datetime-local` holds it. */
function localValue(at: Date) {
  return new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

/** Moves or skips a single post. The rhythm itself is a setting. */
export function ChangePostTime({
  agentId,
  jobId,
  at,
}: {
  agentId: string;
  jobId: string;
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
      run(changePlannedPostTime, { agentId, jobId, at: new Date(value).toISOString() }, close);
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" size="sm" disabled={!hydrated}>
          Change time
        </Button>
      </DialogTrigger>
      <DialogContent className="setting-dialog" aria-describedby={undefined}>
        <DialogTitle>When should it write this post?</DialogTitle>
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
            <p className="muted">
              Later posts follow from this one. To change the rhythm, use How often.
            </p>
          </fieldset>
          <div className="setting-dialog-footer">
            <Button
              type="button"
              variant="ghost"
              disabled={pending}
              onClick={() => {
                run(changePlannedPostTime, { agentId, jobId, skip: 'true' }, close);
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
