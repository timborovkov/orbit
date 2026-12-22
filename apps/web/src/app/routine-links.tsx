import Link from 'next/link';

import { ChevronRight } from 'lucide-react';

import { type AgentRoutine, routineHref, type RoutineNext } from '@/app/agent-routines';
import { Moment } from '@/app/moment';

/** The answer to “what happens next?” in one line. */
export function RoutineLine({ line }: { line: RoutineNext }) {
  if (typeof line === 'string') return line;
  return (
    <>
      Next {line.next} <Moment at={line.at} as={line.next === 'post' ? 'sentence' : 'due'} />
    </>
  );
}

/** Routines as one line each, leading to the place where they are changed. */
export function RoutineLinks({ agentId, routines }: { agentId: string; routines: AgentRoutine[] }) {
  return (
    <ul className="routine-links" role="list">
      {routines.map(({ routine, state, tone, line }) => (
        <li key={routine.id} data-tone={tone}>
          <Link href={routineHref(agentId, routine.id)}>
            <span className="routine-dot" aria-hidden="true" />
            <span>
              <strong>{state.title}</strong>
              <small>
                <RoutineLine line={line} />
              </small>
            </span>
            <ChevronRight size={15} aria-hidden="true" />
          </Link>
        </li>
      ))}
    </ul>
  );
}
