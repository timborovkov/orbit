'use client';

import { useEffect, useId, useRef } from 'react';

import { useSearchParams } from 'next/navigation';

import { AppWindow, CalendarSync } from 'lucide-react';

import { accessSections, configurationSections } from '@/app/agent-settings-sections';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

const configuration = (id: string) => {
  const section = configurationSections.find((candidate) => candidate.id === id);
  if (!section) throw new Error(`Unknown configuration section ${id}`);
  return { key: `configure:${id}`, tab: 'configure', section: id, ...section };
};
const access = (category: string) =>
  accessSections
    .filter((section) => section.category === category)
    .map((section) => ({
      key: `access:${section.id}`,
      tab: 'access',
      section: section.id,
      title: section.title,
      icon: section.icon,
    }));

// One list for every agent setting. Each entry opens the editor that saves it.
const groups = [
  {
    title: 'Agent',
    entries: [configuration('identity'), configuration('behaviour'), configuration('models')],
  },
  {
    title: 'Channels',
    entries: [
      { key: 'routines:', tab: 'routines', section: '', title: 'Routines', icon: CalendarSync },
      configuration('discovery'),
      {
        key: 'browser-settings:',
        tab: 'browser-settings',
        section: '',
        title: 'Browser',
        icon: AppWindow,
      },
    ],
  },
  ...['Operation', 'Permissions', 'Tools and connections'].map((title) => ({
    title,
    entries: access(title),
  })),
];
const entries = groups.flatMap((group) => group.entries);

// Each settings editor mounts its own copy of the list. Choosing an entry of another
// editor hides the copy that had focus, so the copy that appears takes it over.
let focusPending = false;

function open(key: string) {
  const entry = entries.find((candidate) => candidate.key === key);
  if (!entry) return;
  const url = new URL(window.location.href);
  url.hash = '';
  url.searchParams.delete('run');
  url.searchParams.delete('config');
  url.searchParams.delete('access');
  url.searchParams.set('tab', entry.tab);
  if (entry.section)
    url.searchParams.set(entry.tab === 'configure' ? 'config' : 'access', entry.section);
  focusPending = true;
  window.history.pushState(null, '', url);
}

export function AgentSettingsNav() {
  const id = useId();
  const search = useSearchParams();
  const tab = search.get('tab');
  const requested =
    tab === 'routines' || tab === 'browser-settings'
      ? `${tab}:`
      : tab === 'access'
        ? `access:${search.get('access')}`
        : `configure:${search.get('config')}`;
  const current =
    entries.find((entry) => entry.key === requested)?.key ??
    (tab === 'access' ? 'access:lifecycle' : 'configure:identity');
  const list = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!focusPending) return;
    const target = list.current?.offsetParent
      ? list.current.querySelector<HTMLElement>('[aria-pressed="true"]')
      : document.getElementById(id);
    if (!target?.offsetParent) return;
    focusPending = false;
    target.focus({ preventScroll: true });
  }, [current, id]);
  return (
    <>
      <div className="access-sections-compact">
        <label className="field-hint" htmlFor={id}>
          Settings
        </label>
        <Select
          value={current}
          onValueChange={(value) => {
            open(value);
          }}
        >
          <SelectTrigger id={id} className="w-full" aria-label="Settings section">
            <SelectValue>{entries.find((entry) => entry.key === current)?.title}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {groups.map((group) => (
              <SelectGroup key={group.title}>
                <SelectLabel className="task-group-label">{group.title}</SelectLabel>
                {group.entries.map((entry) => (
                  <SelectItem key={entry.key} value={entry.key}>
                    {entry.title}
                  </SelectItem>
                ))}
              </SelectGroup>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="access-sections-shell">
        <nav ref={list} className="access-sections" aria-label="Settings sections">
          {groups.map((group) => (
            <div className="access-nav-group" key={group.title}>
              <p className="task-group-label">{group.title}</p>
              {group.entries.map((entry) => (
                <button
                  key={entry.key}
                  type="button"
                  aria-pressed={current === entry.key}
                  onClick={() => {
                    if (current !== entry.key) open(entry.key);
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
