'use client';

import Link from 'next/link';
import { useSelectedLayoutSegment } from 'next/navigation';

import { ArrowRight } from 'lucide-react';

import { agentLinks } from '@/lib/agent-links';
import { type AgentSetup, setupStepTitles } from '@/lib/agent-setup';

/** Keeps the next setup step in reach on every page but Today, which shows all of them. */
export function AgentSetupStrip({ agentId, setup }: { agentId: string; setup: AgentSetup }) {
  const segment = useSelectedLayoutSegment();
  if (!segment || !setup.next) return null;
  return (
    <p className="setup-strip">
      <span>
        Setup: {setup.done} of {setup.steps.length} done
      </span>
      <Link href={agentLinks.today(agentId)}>
        Next: {setupStepTitles[setup.next].toLowerCase().replace('ai ', 'AI ')}
        <ArrowRight size={14} aria-hidden="true" />
      </Link>
    </p>
  );
}
