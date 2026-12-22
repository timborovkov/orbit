import Link from 'next/link';

import {
  Blocks,
  BookOpen,
  Bot,
  ChevronRight,
  CircleCheck,
  Files,
  FlaskConical,
  LayoutDashboard,
  LockKeyhole,
  LogOut,
  Menu,
  PanelsTopLeft,
  Plug,
  Settings,
  UsersRound,
} from 'lucide-react';

import { logout } from '@/actions/auth';
import { BrandMark } from '@/app/brand-mark';
import { ThemeSwitch } from '@/app/theme';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { SubmitButton } from '@/components/ui/submit-button';
import type { ConsoleNavHref } from '@/lib/runtime/console-nav';

const groups = [
  {
    name: 'Workspace',
    links: [
      { href: '/', label: 'Home', icon: LayoutDashboard },
      { href: '/agents', label: 'Agents', icon: Bot },
      { href: '/approvals', label: 'Approvals', icon: CircleCheck },
      { href: '/people', label: 'People', icon: UsersRound },
    ],
  },
  {
    name: 'Shared by your agents',
    links: [
      { href: '/knowledge', label: 'Knowledge', icon: BookOpen },
      { href: '/skills', label: 'Skills', icon: Blocks },
      { href: '/mcp', label: 'Connected tools', icon: Plug },
    ],
  },
  {
    name: 'Setup',
    links: [
      { href: '/templates', label: 'Templates', icon: Files },
      { href: '/evaluations', label: 'Evaluations', icon: FlaskConical },
      { href: '/settings', label: 'Settings', icon: Settings },
    ],
  },
] as const;

function Brand() {
  return (
    <Link href="/" className="brand" aria-label="Orbit home">
      <BrandMark size={36} />
      <span>Orbit</span>
    </Link>
  );
}

export function WorkspaceHeader({
  email,
  current,
  pendingApprovalCount,
  authDisabled = false,
}: {
  current?: ConsoleNavHref;
  email?: string;
  pendingApprovalCount: number;
  authDisabled?: boolean;
}) {
  const navigation = groups.map((group) => ({
    name: group.name,
    links: group.links.map(({ href, label, icon: Icon }) => (
      <Link key={href} href={href} aria-current={href === current ? 'page' : undefined}>
        <Icon size={17} strokeWidth={1.65} aria-hidden="true" />
        {label}
        {href === '/approvals' && pendingApprovalCount > 0 && (
          <>
            <span className="nav-count" aria-hidden="true">
              {pendingApprovalCount}
            </span>
            <span className="sr-only"> ({pendingApprovalCount} pending)</span>
          </>
        )}
      </Link>
    )),
  }));
  const section = groups.find((group) => group.links.some((link) => link.href === current));
  const active = section?.links.find((link) => link.href === current);
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <aside className="console-rail">
        <div className="rail-brand">
          <Brand />
        </div>
        <nav aria-label="Workspace" className="rail-navigation">
          {navigation.map((group) => (
            <div className="rail-group" key={group.name}>
              <p className="nav-group-label">{group.name}</p>
              {group.links}
            </div>
          ))}
        </nav>
        <div className="rail-account">
          <LockKeyhole size={16} aria-hidden="true" />
          <div>
            <strong>Private workspace</strong>
            {email && <bdi>{email}</bdi>}
          </div>
        </div>
      </aside>
      <header className="console-bar">
        <div className="compact-brand">
          <Brand />
        </div>
        <div className="console-location">
          <PanelsTopLeft size={16} aria-hidden="true" />
          <span>{section?.name ?? 'Workspace'}</span>
          {active && (
            <>
              <ChevronRight size={13} aria-hidden="true" />
              <Link href={active.href}>{active.label}</Link>
            </>
          )}
        </div>
        <div className="header-actions">
          <ThemeSwitch />
          {!authDisabled && (
            <form action={logout}>
              <SubmitButton
                variant="ghost"
                size="sm"
                className="workspace-sign-out"
                pendingLabel="Signing out…"
                aria-label="Sign out"
                title="Sign out"
              >
                <LogOut size={16} aria-hidden="true" />
                <span>Sign out</span>
              </SubmitButton>
            </form>
          )}
          <div className="compact-navigation">
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="icon" aria-label="Workspace navigation">
                  <Menu size={19} />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="library-menu console-menu">
                {navigation.map((group) => (
                  <DropdownMenuGroup key={group.name} aria-label={group.name}>
                    <DropdownMenuLabel className="nav-group-label">{group.name}</DropdownMenuLabel>
                    {group.links.map((link) => (
                      <DropdownMenuItem key={link.key} asChild>
                        {link}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuGroup>
                ))}
                {email && <DropdownMenuLabel className="menu-account">{email}</DropdownMenuLabel>}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </header>
    </>
  );
}
