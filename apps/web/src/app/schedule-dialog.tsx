'use client';

import { type FormEvent, type ReactNode, useState } from 'react';

import { deleteSchedule, saveSchedule } from '@/actions/mission';
import { useAction } from '@/app/use-action';
import { useHydrated } from '@/app/use-hydrated';
import { Button } from '@/components/ui/button';
import { ChoiceSelect } from '@/components/ui/choice-select';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Field, FieldLabel, FieldLegend, FieldSet } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { localValue } from '@/lib/local-time';
import type { Cadence } from '@/lib/runtime/schedules/cadence';

export interface EditableSchedule {
  id: string;
  text: string;
  cadence: Cadence | null;
  nextAt: string;
}

const rhythms = [
  { value: 'once', label: 'Once' },
  { value: 'hours', label: 'Every few hours' },
  { value: 'day', label: 'Every day' },
  { value: 'week', label: 'On certain weekdays' },
  { value: 'month', label: 'Every month' },
];
const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function WhenFields({ schedule, timeZone }: { schedule?: EditableSchedule; timeZone: string }) {
  const cadence = schedule?.cadence;
  const [every, setEvery] = useState<string>(cadence?.every ?? (schedule ? 'once' : 'day'));
  const byInstant = every === 'once' || every === 'hours';
  return (
    <>
      <Field>
        <FieldLabel htmlFor="schedule-every">How often</FieldLabel>
        <ChoiceSelect
          id="schedule-every"
          name="every"
          value={every}
          onValueChange={setEvery}
          options={rhythms}
        />
      </Field>
      {every === 'hours' && (
        <Field>
          <FieldLabel htmlFor="schedule-hours">Hours between</FieldLabel>
          <Input
            id="schedule-hours"
            name="hours"
            type="number"
            min={1}
            max={168}
            required
            defaultValue={cadence?.every === 'hours' ? cadence.hours : 24}
          />
        </Field>
      )}
      {byInstant && (
        <Field>
          <FieldLabel htmlFor="schedule-at">
            {every === 'once' ? 'Date and time' : 'First time (optional)'}
          </FieldLabel>
          <Input
            id="schedule-at"
            name="time"
            type="datetime-local"
            required={every === 'once'}
            defaultValue={schedule && localValue(new Date(schedule.nextAt))}
          />
        </Field>
      )}
      {every === 'week' && (
        <FieldSet>
          <FieldLegend variant="label">Weekdays</FieldLegend>
          <div className="weekday-choice">
            {days.map((label, index) => (
              <label key={label}>
                <input
                  type="checkbox"
                  name="days"
                  value={index + 1}
                  defaultChecked={cadence?.every === 'week' && cadence.days.includes(index + 1)}
                />
                {label}
              </label>
            ))}
          </div>
        </FieldSet>
      )}
      {every === 'month' && (
        <Field>
          <FieldLabel htmlFor="schedule-day">Day of the month</FieldLabel>
          <Input
            id="schedule-day"
            name="day"
            type="number"
            min={1}
            max={31}
            required
            defaultValue={cadence?.every === 'month' ? cadence.day : 1}
          />
        </Field>
      )}
      {!byInstant && (
        <Field>
          <FieldLabel htmlFor="schedule-time">Time ({timeZone.replaceAll('_', ' ')})</FieldLabel>
          <Input
            id="schedule-time"
            name="time"
            type="time"
            required
            defaultValue={cadence && cadence.every !== 'hours' ? cadence.time : '09:00'}
          />
        </Field>
      )}
    </>
  );
}

/** Adds a reminder, or changes one the administrator wrote. */
export function ScheduleDialog({
  agentId,
  agentName,
  timeZone,
  schedule,
  routineId,
  text = '',
  children,
}: {
  agentId: string;
  agentName: string;
  timeZone: string;
  schedule?: EditableSchedule;
  routineId?: string;
  text?: string;
  /** The label of the button that opens it. */
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [pending, run] = useAction();
  const hydrated = useHydrated();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const every = form.get('every');
    const time = form.get('time');
    if ((every === 'once' || every === 'hours') && typeof time === 'string' && time)
      form.set('at', new Date(time).toISOString());
    run(saveSchedule, form, () => {
      setOpen(false);
    });
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" size="sm" disabled={!hydrated}>
          {children}
        </Button>
      </DialogTrigger>
      <DialogContent className="setting-dialog">
        <DialogTitle>{schedule ? 'Change this reminder' : 'New reminder'}</DialogTitle>
        <DialogDescription>
          {agentName} gets it as a message and decides what to do. It gives no extra permissions.
        </DialogDescription>
        <form onSubmit={submit}>
          <fieldset disabled={pending}>
            <input type="hidden" name="agentId" value={agentId} />
            {schedule && <input type="hidden" name="scheduleId" value={schedule.id} />}
            {routineId && <input type="hidden" name="routineId" value={routineId} />}
            <Field>
              <FieldLabel htmlFor="schedule-text">What to remind it of</FieldLabel>
              <Textarea
                id="schedule-text"
                name="text"
                rows={4}
                maxLength={4000}
                required
                defaultValue={schedule?.text ?? text}
              />
            </Field>
            <WhenFields schedule={schedule} timeZone={timeZone} />
          </fieldset>
          <div className="setting-dialog-footer">
            {schedule && (
              <Button
                type="button"
                variant="ghost"
                disabled={pending}
                onClick={() => {
                  run(deleteSchedule, { agentId, scheduleId: schedule.id }, () => {
                    setOpen(false);
                  });
                }}
              >
                Delete
              </Button>
            )}
            <Button type="submit" disabled={pending}>
              {pending ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
