import Link from 'next/link';

import { AgentAvatar } from '@/app/agent-avatar';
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
          <Link title="Browse and compare versions" href={`/agents/${id}/versions`}>
            {runningVersion
              ? `Editing v${version} · Running v${runningVersion}`
              : `Version ${version}`}
          </Link>
          <span className="muted">{keyLabel}</span>
          <Link className="person-source-link" href={`/agents/${id}/chat`}>
            Admin chat
          </Link>
        </div>
      </div>
    </>
  );
}
