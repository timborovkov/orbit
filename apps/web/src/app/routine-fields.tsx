'use client';

import { type ReactNode, useId, useState } from 'react';

import { useTimeZone } from '@/app/viewer-clock';
import { type Choice, ChoiceSelect } from '@/components/ui/choice-select';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import type { PostingRhythm } from '@/lib/routine-plan';
import { discoveryCostHint } from '@/lib/runtime/x/discovery-cost';

const custom = 'custom';

/** The usual answers as a list, with room for any other number. */
export function PresetField({
  name,
  label,
  unit,
  value,
  presets,
  min,
  max,
}: {
  name: string;
  label: string;
  unit: string;
  value: number;
  presets: Choice[];
  min: number;
  max: number;
}) {
  const id = useId();
  const [choice, setChoice] = useState(
    presets.some((preset) => preset.value === String(value)) ? String(value) : custom,
  );
  return (
    <>
      <Field>
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
        <ChoiceSelect
          id={id}
          value={choice}
          onValueChange={setChoice}
          options={[...presets, { value: custom, label: 'Something else…' }]}
        />
      </Field>
      {choice === custom ? (
        <Field>
          <FieldLabel htmlFor={`${id}-custom`}>{unit}</FieldLabel>
          <Input
            id={`${id}-custom`}
            type="number"
            name={name}
            min={min}
            max={max}
            defaultValue={value}
            required
          />
        </Field>
      ) : (
        <input type="hidden" name={name} value={choice} />
      )}
    </>
  );
}

/** How often to search, next to what that costs. */
export function SearchPaceFields({
  minutes,
  initialMaxPosts,
  queryCount,
}: {
  minutes: number;
  initialMaxPosts: number;
  queryCount: number;
}) {
  const id = useId();
  const [posts, setPosts] = useState(initialMaxPosts);
  return (
    <>
      <PresetField
        name="intervalMinutes"
        label="Search"
        unit="Minutes between searches"
        value={minutes}
        min={1}
        max={1440}
        presets={[
          { value: '5', label: 'Every 5 minutes' },
          { value: '15', label: 'Every 15 minutes' },
          { value: '30', label: 'Every 30 minutes' },
          { value: '60', label: 'Every hour' },
          { value: '240', label: 'Every 4 hours' },
          { value: '1440', label: 'Once a day' },
        ]}
      />
      <Field>
        <FieldLabel htmlFor={id}>Posts to read each time, at most</FieldLabel>
        <Input
          id={id}
          name="xDiscoveryMaxPostsPerPoll"
          type="number"
          min={1}
          max={50}
          required
          value={posts}
          onChange={(event) => {
            setPosts(Number(event.target.value));
          }}
          aria-describedby={`${id}-cost`}
        />
        <FieldDescription id={`${id}-cost`}>
          {discoveryCostHint({ queryCount, maxPostsPerPoll: posts, paused: false })}
        </FieldDescription>
      </Field>
    </>
  );
}

const rhythms: { value: PostingRhythm; label: string; hint: string }[] = [
  {
    value: 'weekly',
    label: 'A few times a week',
    hint: 'It spreads the posts out, at slightly different times.',
  },
  { value: 'interval', label: 'At a fixed interval', hint: 'The same number of hours apart.' },
  {
    value: 'none',
    label: 'Only when it plans one itself',
    hint: 'No regular posts. This also clears its topics and hours.',
  },
];

export function PostingRhythmFields({
  initial,
  hours,
  minimumHours,
  hasPlan,
  weeklyMinimum,
  weeklyMaximum,
  dailyLimit,
  spacingHours,
}: {
  initial: PostingRhythm;
  hours: number;
  minimumHours: number;
  /** Hours and topics are saved in the posting plan, which a fixed interval keeps. */
  hasPlan: boolean;
  weeklyMinimum: string;
  weeklyMaximum: string;
  dailyLimit: string;
  spacingHours: string;
}) {
  const id = useId();
  const [rhythm, setRhythm] = useState(initial);
  const planned = rhythm === 'weekly' || (rhythm === 'interval' && hasPlan);
  const number = (name: string, label: string, value: string, min: number, max: number) => (
    <Field>
      <FieldLabel htmlFor={id + name}>{label}</FieldLabel>
      <Input
        id={id + name}
        name={name}
        type="number"
        min={min}
        max={max}
        required
        defaultValue={value}
      />
    </Field>
  );
  return (
    <>
      <fieldset className="option-cards">
        <legend className="sr-only">How often</legend>
        {rhythms.map(({ value, label, hint }) => (
          <label key={value}>
            <input
              type="radio"
              name="rhythm"
              value={value}
              checked={rhythm === value}
              onChange={() => {
                setRhythm(value);
              }}
            />
            <span>
              <strong>{label}</strong>
              <small>{hint}</small>
            </span>
          </label>
        ))}
      </fieldset>
      {planned && <input type="hidden" name="editorialEnabled" value="on" />}
      {rhythm === 'interval' ? (
        <PresetField
          name="intervalHours"
          label="Post"
          unit="Hours between posts"
          value={hours}
          min={minimumHours}
          max={168}
          presets={[
            { value: '4', label: 'Every 4 hours' },
            { value: '8', label: 'Every 8 hours' },
            { value: '12', label: 'Twice a day' },
            { value: '24', label: 'Once a day' },
            { value: '48', label: 'Every 2 days' },
            { value: '168', label: 'Once a week' },
          ].filter(({ value }) => Number(value) >= minimumHours)}
        />
      ) : (
        <input type="hidden" name="intervalHours" value="" />
      )}
      {rhythm === 'weekly' ? (
        <div className="field-pair">
          {number('weeklyMinimum', 'At least per week', weeklyMinimum, 0, 168)}
          {number('weeklyMaximum', 'At most per week', weeklyMaximum, 1, 168)}
        </div>
      ) : (
        planned && (
          <>
            <input type="hidden" name="weeklyMinimum" value={weeklyMinimum} />
            <input type="hidden" name="weeklyMaximum" value={weeklyMaximum} />
          </>
        )
      )}
      {planned && (
        <div className="field-pair">
          {number('dailyLimit', 'At most per day', dailyLimit, 1, 24)}
          {number('spacingHours', 'Hours apart, at least', spacingHours, 0, 168)}
        </div>
      )}
    </>
  );
}

function TimeRange({
  name,
  legend,
  hint,
  start,
  end,
}: {
  name: string;
  legend: string;
  hint: string;
  start: string;
  end: string;
}) {
  const id = useId();
  return (
    <fieldset className="time-range">
      <legend>{legend}</legend>
      <p className="muted">{hint}</p>
      <div className="field-pair">
        {(
          [
            ['Start', 'From', start],
            ['End', 'Until', end],
          ] as const
        ).map(([edge, label, value]) => (
          <Field key={edge}>
            <FieldLabel htmlFor={id + edge}>{label}</FieldLabel>
            <Input id={id + edge} type="time" name={name + edge} defaultValue={value} />
          </Field>
        ))}
      </div>
    </fieldset>
  );
}

export function PostingHoursFields({
  timezone,
  preferred,
  quiet,
}: {
  /** Absent until hours were chosen once, when the reader's own is the best guess. */
  timezone?: string;
  preferred: { start: string; end: string };
  quiet: { start: string; end: string };
}) {
  const id = useId();
  const here = useTimeZone();
  return (
    <>
      <input type="hidden" name="editorialEnabled" value="on" />
      <TimeRange
        name="preferred"
        legend="Best time to post"
        hint="It aims for these hours."
        {...preferred}
      />
      <TimeRange name="quiet" legend="Quiet hours" hint="It never posts then." {...quiet} />
      <Field>
        <FieldLabel htmlFor={id}>Timezone</FieldLabel>
        <Input
          id={id}
          name="timezone"
          list={`${id}-zones`}
          defaultValue={timezone ?? here}
          required
        />
        <datalist id={`${id}-zones`}>
          {Intl.supportedValuesOf('timeZone').map((zone) => (
            <option key={zone} value={zone} />
          ))}
        </datalist>
      </Field>
    </>
  );
}

export function CheckField({
  name,
  value = 'on',
  checked,
  children,
}: {
  name: string;
  value?: string;
  checked?: boolean;
  children: ReactNode;
}) {
  return (
    <label className="check-field">
      <input type="checkbox" name={name} value={value} defaultChecked={checked} />
      {children}
    </label>
  );
}
