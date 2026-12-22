'use client';

import { type KeyboardEvent, useEffect, useId, useRef } from 'react';

import { useSearchParams } from 'next/navigation';

import { useHydrated } from '@/app/use-hydrated';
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

interface WorkspaceTabItem {
  /** Tasks that share an area appear together as that area's views. */
  area: string;
  id: string;
  label: string;
  count?: number;
  /** Counts that ask for the administrator's attention also badge the area. */
  attention?: boolean;
  /** The panel carries its own section list, so its area shows no row of views. */
  ownNavigation?: boolean;
  /** Panels stay mounted to keep drafts. A read-only summary can leave the page instead. */
  unmountWhenHidden?: boolean;
  /** A channel that is switched off leaves the navigation. Its panel still opens from a link. */
  unlisted?: boolean;
  content: React.ReactNode;
}

function nextIndex(event: KeyboardEvent, index: number, length: number) {
  if (event.key === 'ArrowRight') return (index + 1) % length;
  if (event.key === 'ArrowLeft') return (index - 1 + length) % length;
  if (event.key === 'Home') return 0;
  if (event.key === 'End') return length - 1;
  return undefined;
}

export function WorkspaceTabs({
  items,
  notice,
}: {
  items: WorkspaceTabItem[];
  /** Shown above every view except the first. */
  notice?: React.ReactNode;
}) {
  const prefix = useId();
  const hydrated = useHydrated();
  // Such an area has no row of views: one task, or panels that list their own sections.
  const direct = (area: (typeof areas)[number]) =>
    area.tasks.length === 1 || area.tasks.every((task) => task.ownNavigation);
  const openedHistoryRun = useRef<HTMLDetailsElement | null>(null);
  // Returning to an area reopens the view the administrator last used there.
  const lastViewed = useRef<Record<string, string>>({});
  const search = useSearchParams();
  const historyRunId = search.get('run');
  const requestedTab = workspaceLocation(search).tab;
  const selected = items.find((item) => item.id === requestedTab)?.id ?? items[0]?.id;

  const listed = items.filter((item) => !item.unlisted || item.id === selected);
  const areas = [...new Set(listed.map((item) => item.area))].map((label) => ({
    label,
    tasks: listed.filter((item) => item.area === label),
  }));

  const selectedItem = items.find((item) => item.id === selected);
  const selectedArea = areas.find((area) => area.label === selectedItem?.area);

  function selectTab(id: string) {
    if (id === selected) return;
    const url = new URL(window.location.href);
    // Email and memory paging describe the server-loaded records in the mounted panels.
    // Keep them when switching tasks so a reload restores those same records.
    for (const key of ['run', 'config', 'access', 'xConnection']) url.searchParams.delete(key);
    url.hash = '';
    url.searchParams.set('tab', id);
    openedHistoryRun.current = null;
    window.history.pushState(null, '', url);
  }

  function areaTarget(area: (typeof areas)[number]) {
    return (
      area.tasks.find((task) => task.id === lastViewed.current[area.label])?.id ?? area.tasks[0].id
    );
  }

  const selectedAreaLabel = selectedItem?.area;
  useEffect(() => {
    // Panels with their own navigation change the view without going through selectTab.
    if (selectedAreaLabel && selected) lastViewed.current[selectedAreaLabel] = selected;
  }, [selectedAreaLabel, selected]);

  useEffect(() => {
    const url = new URL(window.location.href);
    // Only the browser knows the fragment, which old links used to name a setting.
    const { tab, routine } = workspaceLocation(url.searchParams, url.hash);
    const moved = tab !== selected || routine !== workspaceLocation(url.searchParams).routine;
    if (tab && moved && items.some((item) => item.id === tab)) {
      url.searchParams.set('tab', tab);
      if (routine) {
        url.searchParams.set('routine', routine);
        url.hash = '';
      }
      window.history.replaceState(null, '', url);
      return;
    }
    const target = url.hash && document.getElementById(url.hash.slice(1));
    if (!target || !target.closest('.channel-page, .mission-log')) return;
    const disclosure = target.closest('details');
    if (disclosure) disclosure.open = true;
    // A setting of an activity that is off stays hidden, so land on the activity instead.
    const landing = target.checkVisibility()
      ? target
      : (disclosure?.querySelector('summary') ?? target);
    landing.scrollIntoView({ block: 'start' });
    landing.focus({ preventScroll: true });
    // Items change on every refresh. Only a new view should move the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);

  useEffect(() => {
    if (!historyRunId) return;
    const run = document.getElementById(`run-${historyRunId}`);
    if (!(run instanceof HTMLDetailsElement) || openedHistoryRun.current === run) return;
    openedHistoryRun.current = run;
    run.open = true;
    run.scrollIntoView({ block: 'start' });
    run.querySelector('summary')?.focus({ preventScroll: true });
  }, [historyRunId, items]);

  return (
    <>
      <div className="agent-tabs-compact">
        <label className="sr-only" htmlFor={`${prefix}-compact`}>
          Agent workspace section
        </label>
        <Select
          disabled={!hydrated}
          value={selectedArea && direct(selectedArea) ? selectedArea.tasks[0].id : selected}
          onValueChange={(value) => {
            const area = areas.find((candidate) => candidate.tasks[0].id === value);
            if (area && area === selectedArea && direct(area)) return;
            selectTab(area && direct(area) ? areaTarget(area) : value);
          }}
        >
          <SelectTrigger
            id={`${prefix}-compact`}
            className="agent-tabs-compact-trigger w-full"
            aria-label="Agent workspace section"
          >
            <SelectValue>
              {selectedArea && selectedArea.tasks.length > 1 && direct(selectedArea)
                ? selectedArea.label
                : `${selectedItem?.label}${selectedItem?.count ? ` ${selectedItem.count}` : ''}`}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {areas.map((area) =>
              direct(area) ? (
                <SelectItem key={area.label} value={area.tasks[0].id}>
                  {area.tasks.length === 1 ? area.tasks[0].label : area.label}
                  {area.tasks[0].count ? ` ${area.tasks[0].count}` : ''}
                </SelectItem>
              ) : (
                <SelectGroup key={area.label}>
                  <SelectLabel className="task-group-label">{area.label}</SelectLabel>
                  {area.tasks.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.label}
                      {item.count ? ` ${item.count}` : ''}
                    </SelectItem>
                  ))}
                </SelectGroup>
              ),
            )}
          </SelectContent>
        </Select>
      </div>
      <div className="agent-nav">
        <div className="agent-areas" role="tablist" aria-label="Agent workspace">
          {areas.map((area, index) => {
            const single = area.tasks.length === 1;
            const current = area === selectedArea;
            const attention = area.tasks.reduce(
              (sum, task) => sum + (task.attention || single ? (task.count ?? 0) : 0),
              0,
            );
            return (
              <button
                key={area.label}
                type="button"
                role="tab"
                disabled={!hydrated}
                id={`${prefix}-area-${index}`}
                // Every panel stays in the page, so an area always controls a real tabpanel.
                aria-controls={`${prefix}-${current ? selected : area.tasks[0].id}`}
                aria-selected={current}
                tabIndex={current ? 0 : -1}
                onClick={() => {
                  if (!current) selectTab(areaTarget(area));
                }}
                onKeyDown={(event) => {
                  const next = nextIndex(event, index, areas.length);
                  if (next === undefined) return;
                  event.preventDefault();
                  selectTab(areaTarget(areas[next]));
                  document.getElementById(`${prefix}-area-${next}`)?.focus();
                }}
              >
                {area.label}
                {attention > 0 && <span className="tab-count">{attention}</span>}
              </button>
            );
          })}
        </div>
        {selectedArea && !direct(selectedArea) && (
          <div className="agent-views" role="tablist" aria-label={`${selectedArea.label} views`}>
            {selectedArea.tasks.map((item, index) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                disabled={!hydrated}
                id={`${prefix}-${item.id}-tab`}
                aria-controls={`${prefix}-${item.id}`}
                aria-selected={selected === item.id}
                tabIndex={selected === item.id ? 0 : -1}
                onClick={() => {
                  selectTab(item.id);
                }}
                onKeyDown={(event) => {
                  const next = nextIndex(event, index, selectedArea.tasks.length);
                  if (next === undefined) return;
                  event.preventDefault();
                  const target = selectedArea.tasks[next];
                  selectTab(target.id);
                  document.getElementById(`${prefix}-${target.id}-tab`)?.focus();
                }}
              >
                {item.label}
                {Boolean(item.count) && <span className="tab-count">{item.count}</span>}
              </button>
            ))}
          </div>
        )}
      </div>

      {selected !== items[0]?.id && notice}
      {items.map((item) => {
        const area = areas.find((candidate) => candidate.label === item.area);
        const labelledBy =
          area && direct(area)
            ? `${prefix}-area-${areas.indexOf(area)}`
            : `${prefix}-${item.id}-tab`;
        return (
          <div
            key={item.id}
            className="workspace-tab-panel"
            id={`${prefix}-${item.id}`}
            role="tabpanel"
            // The view tab only exists while its area is open.
            aria-labelledby={selected === item.id ? labelledBy : undefined}
            aria-label={selected === item.id ? undefined : item.label}
            hidden={selected !== item.id}
          >
            {item.unmountWhenHidden && selected !== item.id ? null : item.content}
          </div>
        );
      })}
    </>
  );
}
