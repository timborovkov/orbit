'use client';

import { useId } from 'react';

import { useSearchParams } from 'next/navigation';

import { settingsSections } from '@/app/agent-settings-sections';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { workspaceLocation } from '@/lib/agent-location';

const groups = [...new Set(settingsSections.map((section) => section.category))].map((title) => ({
  title,
  entries: settingsSections.filter((section) => section.category === title),
}));

export function useSettingsSection() {
  const { access } = workspaceLocation(useSearchParams());
  return settingsSections.find((section) => section.id === access)?.id ?? 'lifecycle';
}

function open(id: string) {
  const url = new URL(window.location.href);
  url.hash = '';
  for (const key of ['run', 'config', 'xConnection']) url.searchParams.delete(key);
  url.searchParams.set('tab', 'access');
  url.searchParams.set('access', id);
  window.history.pushState(null, '', url);
}

export function AgentSettingsNav() {
  const id = useId();
  const current = useSettingsSection();
  return (
    <>
      <div className="access-sections-compact">
        <label className="field-hint" htmlFor={id}>
          Settings
        </label>
        <Select value={current} onValueChange={open}>
          <SelectTrigger id={id} className="w-full" aria-label="Settings section">
            <SelectValue>
              {settingsSections.find((entry) => entry.id === current)?.title}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {groups.map((group) => (
              <SelectGroup key={group.title}>
                <SelectLabel className="task-group-label">{group.title}</SelectLabel>
                {group.entries.map((entry) => (
                  <SelectItem key={entry.id} value={entry.id}>
                    {entry.title}
                  </SelectItem>
                ))}
              </SelectGroup>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="access-sections-shell">
        <nav className="access-sections" aria-label="Settings sections">
          {groups.map((group) => (
            <div className="access-nav-group" key={group.title}>
              <p className="task-group-label">{group.title}</p>
              {group.entries.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  aria-pressed={current === entry.id}
                  onClick={() => {
                    if (current !== entry.id) open(entry.id);
                  }}
                >
                  <entry.icon size={16} aria-hidden="true" />
                  {entry.title}
                </button>
              ))}
            </div>
          ))}
        </nav>
      </div>
    </>
  );
}
