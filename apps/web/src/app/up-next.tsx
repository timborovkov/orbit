'use client';

import Link from 'next/link';

import { ChevronRight } from 'lucide-react';

import { Moment } from '@/app/moment';
import { ScheduleDialog } from '@/app/schedule-dialog';
import { useHydrated } from '@/app/use-hydrated';
import { Group } from '@/components/group';
import { Sheet, SheetContent, SheetTrigger } from '@/components/ui/sheet';
import { agentLinks } from '@/lib/agent-links';
import { canAcceptBackgroundWork, type LifecycleState } from '@/lib/lifecycle';
import { cadenceText } from '@/lib/runtime/schedules/cadence';
import type { Schedule } from '@/lib/runtime/schedules/store';
import type { RoutineBoard } from '@/lib/server/routine-board';

interface Agent {
  agentId: string;
  agentName: string;
  timeZone: string;
}

type PlannedSchedule = Pick<Schedule, 'id' | 'owner' | 'text' | 'cadence' | 'nextAt'>;

function RowContent({ at, text, detail }: { at: Date; text: string; detail: string }) {
  return (
    <>
      <Moment at={at.toISOString()} />
      <span className="timeline-text">{text}</span>
      <small>{detail}</small>
      <ChevronRight className="setting-row-chevron" size={16} aria-hidden="true" />
    </>
  );
}

/** The administrator's reminder opens to change, the agent's own only to read. */
function Reminder({ schedule, agent }: { schedule: PlannedSchedule; agent: Agent }) {
  const hydrated = useHydrated();
  const { id, owner, text, cadence, nextAt } = schedule;
  const own = owner === 'agent';
  const rhythm = cadence ? cadenceText(cadence) : own ? 'Its own reminder' : 'Your reminder';
  const row = (
    <button type="button" className="timeline-row" disabled={!hydrated}>
      <RowContent at={nextAt} text={text} detail={rhythm} />
    </button>
  );
  if (!own)
    return (
      <ScheduleDialog
        key={nextAt.toISOString()}
        {...agent}
        schedule={{ id, text, cadence, nextAt: nextAt.toISOString() }}
        trigger={row}
      />
    );
  return (
    <Sheet>
      <SheetTrigger asChild>{row}</SheetTrigger>
      <SheetContent
        title={`${agent.agentName}’s own reminder`}
        description={`${agent.agentName} set this for itself. Write to it if it should change.`}
      >
        <div className="sheet-body">
          <p className="reminder-text">{text}</p>
          <p className="muted">
            {cadenceText(cadence)}, next <Moment at={nextAt.toISOString()} as="sentence" />
          </p>
        </div>
      </SheetContent>
    </Sheet>
  );
}

/** What happens at a known time: reminders, and what is written and waits to go out. */
export function UpNext({
  schedules,
  delayed,
  lifecycle,
  ...agent
}: Agent & {
  schedules: PlannedSchedule[];
  delayed: RoutineBoard['delayed'];
  lifecycle: LifecycleState;
}) {
  const rows = [
    ...schedules.map((schedule) => ({
      id: schedule.id,
      at: schedule.nextAt,
      row: <Reminder schedule={schedule} agent={agent} />,
    })),
    ...delayed.map(({ id, at, text, routine }) => ({
      id,
      at,
      row: (
        <Link className="timeline-row" href={agentLinks.ability(agent.agentId, routine)}>
          <RowContent at={at} text={text} detail="Written, waits for its time" />
        </Link>
      ),
    })),
  ].toSorted((a, b) => a.at.getTime() - b.at.getTime());
  return (
    <Group
      id="reminders"
      title="Up next"
      description={
        rows.length > 0 &&
        !canAcceptBackgroundWork(lifecycle) &&
        'Reminders wait while it is paused. Each comes once when you resume it.'
      }
      action={<ScheduleDialog {...agent}>Add a reminder</ScheduleDialog>}
    >
      {rows.length ? (
        <ol className="timeline" role="list">
          {rows.map(({ id, row }) => (
            <li key={id}>{row}</li>
          ))}
        </ol>
      ) : (
        <p className="all-clear">No reminders. It still answers what comes in.</p>
      )}
    </Group>
  );
}
