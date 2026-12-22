'use client';

import { type ReactNode, useState } from 'react';

import type { ActivityMode } from '@/app/routine-summary';

export type ActivityOption = { value: ActivityMode; label: string; hint: string };

/** The one control of an activity. Its other settings stay out of sight while it is off. */
export function ActivityChoice({
  name,
  initialChoice,
  options,
  children,
}: {
  /** Names the group of options, such as “Publish posts”. */
  name: string;
  initialChoice: ActivityMode;
  options: ActivityOption[];
  children?: ReactNode;
}) {
  const [choice, setChoice] = useState(initialChoice);
  return (
    <>
      <fieldset className="activity-choice">
        <legend className="sr-only">{name}</legend>
        {options.map((option) => (
          <label key={option.value}>
            <input
              type="radio"
              name="choice"
              value={option.value}
              checked={choice === option.value}
              onChange={() => setChoice(option.value)}
            />
            <span>
              <strong>{option.label}</strong>
              <small>{option.hint}</small>
            </span>
          </label>
        ))}
      </fieldset>
      {children && (
        <div className="activity-options" hidden={choice === 'off'}>
          {children}
        </div>
      )}
    </>
  );
}
