'use client';

import { useRef, useState } from 'react';

import Link from 'next/link';

import { MoreHorizontal } from 'lucide-react';

import {
  linkPersonIdentity,
  removeInternalEmailConfirmation,
  unlinkPersonIdentity,
} from '@/actions/people';
import { AccountInputs, type LinkedAccount } from '@/app/person-panels';
import { WorkspaceField } from '@/app/workspace-field';
import { EditPanel } from '@/components/edit-panel';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

/** Someone's account with everything that can be done about it. */
export interface PersonAccount extends LinkedAccount {
  personId: string;
  /** Where the account was seen. */
  links: { label: string; href: string; external?: boolean }[];
  /** Another account of the same person that Orbit matched it with, still to be confirmed. */
  match?: LinkedAccount;
  linked: boolean;
  emailConfirmed: boolean;
}

type Change = 'confirm' | 'unlink' | 'withdraw';

function AccountPanel({
  account,
  change,
  onClose,
}: {
  account: PersonAccount;
  change: Change;
  onClose: () => void;
}) {
  const shared = {
    open: true,
    onOpenChange: (open: boolean) => {
      if (!open) onClose();
    },
  };
  if (change === 'withdraw')
    return (
      <EditPanel
        {...shared}
        title="Withdraw the confirmation?"
        description={`Agents no longer introduce anyone to ${account.label}.`}
        saveLabel="Withdraw"
        action={removeInternalEmailConfirmation}
      >
        <input type="hidden" name="personId" value={account.personId} />
        <input type="hidden" name="identityId" value={account.id} />
      </EditPanel>
    );
  const confirming = change === 'confirm';
  return (
    <EditPanel
      {...shared}
      title={confirming ? 'Confirm the same person' : 'Not the same person'}
      description={
        confirming
          ? `${account.label} and ${account.match?.label} belong to one person.`
          : `${account.label} becomes a person of its own again.`
      }
      saveLabel={confirming ? 'Confirm' : 'Separate'}
      action={confirming ? linkPersonIdentity : unlinkPersonIdentity}
    >
      <AccountInputs name="identity" account={account} />
      {confirming && account.match && <AccountInputs name="target" account={account.match} />}
      <WorkspaceField
        id="account-reason"
        name="reason"
        label="How do you know?"
        required
        maxLength={1000}
      />
    </EditPanel>
  );
}

export function PersonAccountMenu({ account }: { account: PersonAccount }) {
  const [change, setChange] = useState<Change>();
  const trigger = useRef<HTMLButtonElement>(null);
  const choose = (next: Change) => () => {
    setChange(next);
  };
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            ref={trigger}
            type="button"
            variant="ghost"
            size="icon"
            aria-label={`Actions for ${account.label}`}
          >
            <MoreHorizontal size={16} aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {account.links.map(({ label, href, external }) => (
            <DropdownMenuItem key={href} asChild>
              {external ? (
                <a href={href} target="_blank" rel="noreferrer">
                  {label}
                </a>
              ) : (
                <Link href={href}>{label}</Link>
              )}
            </DropdownMenuItem>
          ))}
          {account.match && account.sourceId && account.match.sourceId && (
            <DropdownMenuItem onSelect={choose('confirm')}>
              Confirm the same person
            </DropdownMenuItem>
          )}
          {account.sourceId && account.linked && (
            <DropdownMenuItem onSelect={choose('unlink')}>Not the same person</DropdownMenuItem>
          )}
          {account.sourceId && (
            <DropdownMenuItem asChild>
              <Link href={`/people?link=${account.id}`}>Same as someone else</Link>
            </DropdownMenuItem>
          )}
          {account.emailConfirmed && (
            <DropdownMenuItem onSelect={choose('withdraw')}>Withdraw confirmation</DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {change && (
        <AccountPanel
          account={account}
          change={change}
          onClose={() => {
            setChange(undefined);
            // The menu that opened the panel is gone, so the focus goes back to its button.
            requestAnimationFrame(() => trigger.current?.focus());
          }}
        />
      )}
    </>
  );
}
