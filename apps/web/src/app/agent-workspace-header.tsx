import Link from 'next/link';

import { FlaskConical, MessageSquare } from 'lucide-react';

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
}: {
  id: string;
  name: string;
  pictureKey: string | null;
  role: string;
  lifecycle: LifecycleState;
  version: number;
  runningVersion?: number;
}) {
  const versionLabel =
    runningVersion && runningVersion !== version
      ? `Editing version ${version}, running ${runningVersion}`
      : `Version ${version}`;
  return (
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
          <p className="muted agent-role-line">
            {role && <span>{role}</span>}
            <Link title="See and compare earlier briefs" href={`/agents/${id}/versions`}>
              {versionLabel}
            </Link>
          </p>
        </div>
      </div>
      <div className="agent-header-actions">
        <AgentSettingsFinder />
        <Link className="button button-outline button-small" href={`/agents/${id}/chat`}>
          <MessageSquare aria-hidden="true" />
          Chat with {name}
        </Link>
        <Link className="button button-outline button-small" href={`/agents/${id}?tab=playground`}>
          <FlaskConical aria-hidden="true" />
          Try it out
        </Link>
      </div>
    </div>
  );
}
