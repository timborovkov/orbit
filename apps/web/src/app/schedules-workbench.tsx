import { Moment } from '@/app/moment';
import { ScheduleDialog } from '@/app/schedule-dialog';
import { canAcceptBackgroundWork, type LifecycleState } from '@/lib/lifecycle';
import { cadenceText } from '@/lib/runtime/schedules/cadence';
import type { Schedule } from '@/lib/runtime/schedules/store';

interface Agent {
  agentId: string;
  agentName: string;
  timeZone: string;
}

function Reminders({ schedules, agent }: { schedules: Schedule[]; agent: Agent }) {
  return (
    <ol className="decisions">
      {schedules.map(({ id, owner, text, cadence, nextAt }) => (
        <li key={id} className="decision">
          <p className="decision-heading">
            <strong>{cadenceText(cadence)}</strong>
            <span className="muted">
              Next <Moment at={nextAt.toISOString()} as="sentence" />
            </span>
          </p>
          <p className="mission-log-text">{text}</p>
          {owner === 'administrator' && (
            <div className="schedule-actions">
              <ScheduleDialog
                key={nextAt.toISOString()}
                {...agent}
                schedule={{ id, text, cadence, nextAt: nextAt.toISOString() }}
              >
                Change
              </ScheduleDialog>
            </div>
          )}
        </li>
      ))}
    </ol>
  );
}

/** Reminders that wake the agent: the administrator's to change, and the agent's own to read. */
export function SchedulesWorkbench({
  schedules,
  lifecycle,
  ...agent
}: Agent & { schedules: Schedule[]; lifecycle: LifecycleState }) {
  const { agentName } = agent;
  const { administrator = [], agent: own = [] } = Object.groupBy(schedules, ({ owner }) => owner);
  return (
    <section className="schedules" aria-labelledby="schedules-heading">
      <div className="editor-section-heading">
        <h2 id="schedules-heading">Schedules</h2>
        <p className="muted">
          Reminders that wake {agentName} at a set time.
          {!canAcceptBackgroundWork(lifecycle) &&
            ' They wait while it is paused, and each comes once when you resume it.'}
        </p>
        <ScheduleDialog {...agent}>Add a reminder</ScheduleDialog>
      </div>
      <h3>Yours</h3>
      {administrator.length ? (
        <Reminders schedules={administrator} agent={agent} />
      ) : (
        <p className="muted">You have not added any.</p>
      )}
      <h3>{agentName}’s own</h3>
      {own.length ? (
        <Reminders schedules={own} agent={agent} />
      ) : (
        <p className="muted">It adds one when it wants to come back to something.</p>
      )}
    </section>
  );
}
