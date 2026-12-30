'use client';

import { type ReactNode, useState } from 'react';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

import {
  Bot,
  CircleCheck,
  LayoutDashboard,
  LibraryBig,
  Menu,
  Plus,
  Settings,
  UsersRound,
} from 'lucide-react';

import { AccountMenu } from '@/app/account-menu';
import { AgentAvatar } from '@/app/agent-avatar';
import { BrandMark } from '@/app/brand-mark';
import { usePendingApprovals } from '@/app/use-pending-approvals';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetTrigger } from '@/components/ui/sheet';
import { agentLinks } from '@/lib/agent-links';
import { lifecycleLabels, type LifecycleState } from '@/lib/lifecycle';
import {
  consoleAgentId,
  type ConsolePlace,
  consolePlace,
  listedAgents,
} from '@/lib/runtime/console-nav';

export interface ConsoleNavInput {
  email: string;
  authDisabled: boolean;
  pendingApprovalCount: number;
  agents: { id: string; name: string; pictureKey: string | null; lifecycle: LifecycleState }[];
  /** Whether there is any agent at all, also when every one is archived. */
  hasAgents: boolean;
}

function Brand() {
  return (
    <Link href="/" className="brand" aria-label="Orbit home">
      <BrandMark size={28} />
      <span>Orbit</span>
    </Link>
  );
}

function PlaceLink({
  place,
  href,
  icon: Icon,
  current,
  onNavigate,
  children,
}: {
  place: ConsolePlace;
  href: string;
  icon: typeof Bot;
  current?: ConsolePlace;
  onNavigate?: () => void;
  children: ReactNode;
}) {
  return (
    <Link href={href} aria-current={place === current ? 'page' : undefined} onClick={onNavigate}>
      <Icon size={17} strokeWidth={1.65} aria-hidden="true" />
      {children}
    </Link>
  );
}

/** Everything the administrator can go to. The same list is the rail and the menu on phones. */
function Navigation({
  agents,
  hasAgents,
  pendingApprovalCount,
  onNavigate,
}: Pick<ConsoleNavInput, 'agents' | 'hasAgents' | 'pendingApprovalCount'> & {
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  const current = consolePlace(pathname);
  const openId = consoleAgentId(pathname);
  const listed = listedAgents(agents, openId);
  const agentOpen = listed.some(({ id }) => id === openId);
  return (
    <nav aria-label="Workspace" className="rail-navigation">
      <div className="rail-group">
        <PlaceLink
          place="home"
          href="/"
          icon={LayoutDashboard}
          current={current}
          onNavigate={onNavigate}
        >
          Home
        </PlaceLink>
        <PlaceLink
          place="approvals"
          href="/approvals"
          icon={CircleCheck}
          current={current}
          onNavigate={onNavigate}
        >
          Approvals
          {pendingApprovalCount > 0 && (
            <>
              <span className="nav-count" aria-hidden="true">
                {pendingApprovalCount}
              </span>
              <span className="sr-only"> ({pendingApprovalCount} pending)</span>
            </>
          )}
        </PlaceLink>
        <PlaceLink
          place="people"
          href="/people"
          icon={UsersRound}
          current={current}
          onNavigate={onNavigate}
        >
          People
        </PlaceLink>
      </div>
      <div className="rail-group rail-agents">
        <p className="nav-group-label">Your agents</p>
        {listed.map(({ id, name, pictureKey, lifecycle }) => (
          <Link
            key={id}
            href={agentLinks.today(id)}
            aria-current={id === openId ? 'page' : undefined}
            onClick={onNavigate}
          >
            <AgentAvatar id={id} name={name} pictureKey={pictureKey} className="rail-avatar" />
            <bdi>{name}</bdi>
            <span
              className="status-dot"
              data-state={lifecycle}
              title={lifecycleLabels[lifecycle]}
              aria-hidden="true"
            />
            <span className="sr-only">, {lifecycleLabels[lifecycle]}</span>
          </Link>
        ))}
        {hasAgents && (
          <PlaceLink
            place="agents"
            href="/agents"
            icon={Bot}
            current={agentOpen ? undefined : current}
            onNavigate={onNavigate}
          >
            All agents
          </PlaceLink>
        )}
        <Link href="/agents?new=1" onClick={onNavigate}>
          <Plus size={17} strokeWidth={1.65} aria-hidden="true" />
          New agent
        </Link>
      </div>
      <div className="rail-group rail-end">
        <PlaceLink
          place="library"
          href="/knowledge"
          icon={LibraryBig}
          current={current}
          onNavigate={onNavigate}
        >
          Library
        </PlaceLink>
        <PlaceLink
          place="settings"
          href="/settings"
          icon={Settings}
          current={current}
          onNavigate={onNavigate}
        >
          Settings
        </PlaceLink>
      </div>
    </nav>
  );
}

export function ConsoleNav({ pendingApprovalCount, ...input }: ConsoleNavInput) {
  const [menuOpen, setMenuOpen] = useState(false);
  const count = usePendingApprovals(pendingApprovalCount);
  const account = <AccountMenu email={input.email} authDisabled={input.authDisabled} />;
  return (
    <>
      <aside className="console-rail">
        <Brand />
        <Navigation
          agents={input.agents}
          hasAgents={input.hasAgents}
          pendingApprovalCount={count}
        />
        {account}
      </aside>
      <header className="console-bar">
        <Brand />
        <Sheet open={menuOpen} onOpenChange={setMenuOpen}>
          <SheetTrigger asChild>
            <Button variant="ghost" size="icon" aria-label="Menu" className="console-bar-menu">
              <Menu size={20} aria-hidden="true" />
              {count > 0 && <span className="console-bar-signal" aria-hidden="true" />}
            </Button>
          </SheetTrigger>
          <SheetContent title="Orbit" side="left" className="console-sheet">
            <div className="sheet-body">
              <Navigation
                agents={input.agents}
                hasAgents={input.hasAgents}
                pendingApprovalCount={count}
                onNavigate={() => {
                  setMenuOpen(false);
                }}
              />
            </div>
            <div className="sheet-footer">{account}</div>
          </SheetContent>
        </Sheet>
      </header>
    </>
  );
}

/** Holds the place of the navigation while its data loads. */
export function ConsoleNavPlaceholder() {
  return (
    <>
      <aside className="console-rail">
        <Brand />
      </aside>
      <header className="console-bar">
        <Brand />
      </header>
    </>
  );
}
