import type { ReactNode } from 'react';

import Link from 'next/link';

import { ArrowRight } from 'lucide-react';

import { sendMissionMessage } from '@/actions/mission';
import { Moment } from '@/app/moment';
import { WorkspaceForm } from '@/app/workspace-form';
import { Field, FieldLabel } from '@/components/ui/field';
import { Textarea } from '@/components/ui/textarea';
import { canAcceptBackgroundWork, type LifecycleState } from '@/lib/lifecycle';
import type { Mission } from '@/lib/server/mission';

function stateLine(mission: Mission | null, lifecycle: LifecycleState): ReactNode {
  if (!canAcceptBackgroundWork(lifecycle)) return 'It does nothing until you resume it.';
  if (!mission) return 'It starts by itself once it has a mission and a model.';
  if (mission.status === 'awake') return 'Working right now.';
  if (mission.status === 'failed') return 'It stopped because of a problem. A message wakes it.';
  if (!mission.wakeAt) return 'Waiting until something arrives.';
  return (
    <>
      Looks at its work again <Moment at={mission.wakeAt.toISOString()} as="due" />
      {mission.wakeReason ? `: ${mission.wakeReason}` : '.'}
    </>
  );
}

/** What the agent is doing in its own words, and a way to tell it something. */
export function AgentPlan({
  id,
  name,
  mission,
  lifecycle,
}: {
  id: string;
  name: string;
  mission: Mission | null;
  lifecycle: LifecycleState;
}) {
  return (
    <section className="surface agent-plan" aria-labelledby="agent-plan-heading">
      <div className="panel-heading">
        <h2 id="agent-plan-heading">Plan</h2>
        <Link className="text-action" href={`/agents/${id}?tab=log`}>
          See what it did
          <ArrowRight aria-hidden="true" size={14} />
        </Link>
      </div>
      <div className="panel-body">
        <p className="muted">{stateLine(mission, lifecycle)}</p>
        {mission?.lastError && (
          <p className="form-error" role="status">
            {mission.lastError}
          </p>
        )}
        {mission?.plan ? (
          <p className="agent-plan-text">{mission.plan}</p>
        ) : (
          <p className="muted">It has not written a plan yet.</p>
        )}
        {mission?.notes && (
          <details className="form-disclosure">
            <summary>Its notes</summary>
            <div className="form-disclosure-body">
              <p className="agent-plan-text">{mission.notes}</p>
            </div>
          </details>
        )}
        {lifecycle !== 'stopped' && (
          <WorkspaceForm action={sendMissionMessage} label="Send">
            <input type="hidden" name="agentId" value={id} />
            <Field>
              <FieldLabel htmlFor="agent-message">Tell {name} something</FieldLabel>
              <Textarea
                id="agent-message"
                name="text"
                rows={2}
                maxLength={16_000}
                required
                placeholder="Focus on pricing questions this week."
              />
            </Field>
          </WorkspaceForm>
        )}
      </div>
    </section>
  );
}
