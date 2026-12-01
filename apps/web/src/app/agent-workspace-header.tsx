import Link from 'next/link';

import { History, MessageSquare } from 'lucide-react';

import { AgentAvatar } from '@/app/agent-avatar';
import { AgentSettingsFinder } from '@/app/agent-settings-finder';
import { lifecycleLabels, type LifecycleState } from '@/lib/lifecycle';

export function AgentWorkspaceHeader({
  id,
  name,
  pictureKey,
  role,
  lifecycle,
  version,
  runningVersion,
  keyLabel,
}: {
  id: string;
  name: string;
  pictureKey: string | null;
  role: string;
  lifecycle: LifecycleState;
  version: number;
  runningVersion?: number;
  keyLabel: string;
}) {
  return (
    <>
      <nav className="agent-breadcrumb" aria-label="Breadcrumb">
        <ol>
          <li>
            <Link href="/agents">Agents</Link>
          </li>
          <li aria-current="page">{name}</li>
        </ol>
      </nav>
      <div className="agent-title-row">
        <div className="agent-title-identity">
          <AgentAvatar id={id} name={name} pictureKey={pictureKey} className="agent-monogram" />
          <div>
            <div className="agent-name-line">
              <h1>{name}</h1>
              <span className="lifecycle-pill" data-state={lifecycle}>
                <i />
                {lifecycleLabels[lifecycle]}
              </span>
            </div>
            <p className="muted">{role || 'Custom agent'}</p>
          </div>
        </div>
        <div className="agent-version">
          <AgentSettingsFinder />
          <Link
            className="button button-ghost button-small"
            title="Browse and compare versions"
            href={`/agents/${id}/versions`}
          >
            <History aria-hidden="true" />
            {runningVersion
              ? `Editing v${version} · Running v${runningVersion}`
              : `Version ${version}`}
          </Link>
          <Link className="button button-outline button-small" href={`/agents/${id}/chat`}>
            <MessageSquare aria-hidden="true" />
            Admin chat
          </Link>
          <Link
            className="muted"
            href={`/agents/${id}?tab=access&access=openrouter`}
            title="Manage the model connection"
          >
            {keyLabel}
          </Link>
        </div>
      </div>
    </>
  );
}
