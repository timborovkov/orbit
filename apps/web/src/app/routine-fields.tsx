'use client';

import { type ReactNode, useId, useState } from 'react';

import { useTimeZone } from '@/app/viewer-clock';
import { type Choice, ChoiceSelect } from '@/components/ui/choice-select';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';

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

export function NumberField({
  name,
  label,
  value,
  min,
  max,
  required = true,
  placeholder,
}: {
  name: string;
  label: string;
  value: string;
  min: number;
  max: number;
  required?: boolean;
  placeholder?: string;
}) {
  const id = useId();
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        id={id}
        name={name}
        type="number"
        min={min}
        max={max}
        required={required}
        placeholder={placeholder}
        defaultValue={value}
      />
    </Field>
  );
}

export function TimeRange({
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
      <legend className="sr-only">{legend}</legend>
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

/** Whose clock its hours follow. The reader's own is the best guess until one was chosen. */
export function TimeZoneField({ value }: { value?: string }) {
  const id = useId();
  const here = useTimeZone();
  return (
    <Field>
      <FieldLabel htmlFor={id}>Timezone</FieldLabel>
      <Input id={id} name="timeZone" list={`${id}-zones`} defaultValue={value ?? here} required />
      <FieldDescription>Everything the agent does at a time of day follows it.</FieldDescription>
      <datalist id={`${id}-zones`}>
        {Intl.supportedValuesOf('timeZone').map((zone) => (
          <option key={zone} value={zone} />
        ))}
      </datalist>
    </Field>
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
