'use client';

import { useTransition } from 'react';

import { ChevronsUpDown, LogOut } from 'lucide-react';

import { logout } from '@/actions/auth';
import { themes, useTheme } from '@/app/use-theme';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

/** Who is signed in, how Orbit looks for them, and the way out. */
export function AccountMenu({ email, authDisabled }: { email: string; authDisabled: boolean }) {
  const { theme, setTheme } = useTheme();
  const [leaving, startTransition] = useTransition();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="account-trigger">
        <span className="sr-only">Account, </span>
        <span className="account-initial" aria-hidden="true">
          {email.slice(0, 1).toUpperCase()}
        </span>
        <bdi>{leaving ? 'Signing out…' : email}</bdi>
        <ChevronsUpDown size={14} aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="library-menu account-menu">
        <DropdownMenuLabel className="nav-group-label">Appearance</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={theme} onValueChange={setTheme} aria-label="Appearance">
          {themes.map(({ value, label, Icon }) => (
            <DropdownMenuRadioItem
              key={value}
              value={value}
              // Stays open, so the choice can be compared.
              onSelect={(event) => {
                event.preventDefault();
              }}
            >
              <Icon aria-hidden="true" />
              {label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        {!authDisabled && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => {
                startTransition(logout);
              }}
            >
              <LogOut aria-hidden="true" />
              Sign out
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
