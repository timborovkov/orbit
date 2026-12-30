'use client';

import { useId } from 'react';

import { themes, useTheme } from '@/app/use-theme';

export function ThemeSwitch() {
  const { theme, setTheme } = useTheme();
  const group = useId();
  return (
    <fieldset className="theme-switch">
      <legend className="sr-only">Appearance</legend>
      {themes.map(({ value, label, Icon }) => (
        <label
          key={value}
          className="theme-option"
          title={value === 'auto' ? 'Auto — follow device appearance' : `${label} appearance`}
        >
          <input
            type="radio"
            name={group}
            value={value}
            checked={theme === value}
            onChange={() => {
              setTheme(value);
            }}
          />
          <span className="theme-segment">
            <Icon size={16} strokeWidth={1.75} aria-hidden="true" />
            <span className="sr-only">{label}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}
