'use client';

import { useId, useState } from 'react';

import Link from 'next/link';
import { useRouter } from 'next/navigation';

import { MoreHorizontal } from 'lucide-react';

import { updateVersionRef } from '@/actions/version-refs';
import { useAction } from '@/app/use-action';
import { useHydrated } from '@/app/use-hydrated';
import { ConfirmChange } from '@/components/confirm-change';
import { EditPanel } from '@/components/edit-panel';
import { Button } from '@/components/ui/button';
import { ChoiceSelect } from '@/components/ui/choice-select';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { agentLinks } from '@/lib/agent-links';
import type { FormValues } from '@/lib/form-values';

interface Version {
  id: string;
  version: number;
  tags: string[];
}

/** What can be done with one saved version: work with it again, or give it a name. */
export function VersionActions({
  agentId,
  name,
  version,
  named,
  latest,
  pin,
  compare,
}: {
  agentId: string;
  name: string;
  version: Version;
  /** Every name in use and the version that has it. */
  named: Record<string, string>;
  latest: Version;
  /** The version the agent is held at, if it does not follow the newest one. */
  pin: string | null;
  compare?: string;
}) {
  const hydrated = useHydrated();
  const field = useId();
  const [pending, run] = useAction();
  const [naming, setNaming] = useState(false);
  const newest = version.id === latest.id;
  const inUse = pin ? version.id === pin : newest;
  const base = { agentId, target: version.id };

  return (
    <>
      {!inUse && !newest && (
        <ConfirmChange
          trigger="Go back to this version"
          title={`Go back to version ${version.version}?`}
          description={`${name} works with it from now on. What you change later waits until you use the newest version again.`}
          confirm="Go back"
          action={updateVersionRef}
          fields={{ ...base, op: 'pin', expected: pin ?? '' }}
        />
      )}
      {newest && pin && (
        <ConfirmChange
          trigger="Use the newest version"
          title="Use the newest version?"
          description={`${name} works with version ${latest.version} from now on, and with everything you change after it.`}
          confirm="Use it"
          action={updateVersionRef}
          fields={{ ...base, op: 'follow', expected: pin }}
        />
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="icon"
            disabled={!hydrated || pending}
            aria-label={`More for version ${version.version}`}
          >
            <MoreHorizontal size={16} aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            onSelect={() => {
              setNaming(true);
            }}
          >
            Give it a name…
          </DropdownMenuItem>
          {version.tags.map((tag) => (
            <DropdownMenuItem
              key={tag}
              onSelect={() => {
                run(updateVersionRef, { ...base, op: 'remove', name: tag, expected: version.id });
              }}
            >
              Remove the name {tag}
            </DropdownMenuItem>
          ))}
          {newest && !pin && (
            <DropdownMenuItem
              onSelect={() => {
                run(updateVersionRef, { ...base, op: 'pin', expected: '' });
              }}
            >
              Stay on this version
            </DropdownMenuItem>
          )}
          {compare && (
            <DropdownMenuItem asChild>
              <Link href={compare}>Compare on your test cases</Link>
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <EditPanel
        title={`Name version ${version.version}`}
        open={naming}
        onOpenChange={setNaming}
        action={(form) => {
          const chosen = form.get('name');
          const holder = typeof chosen === 'string' ? named[chosen.trim()] : undefined;
          const values: FormValues = [
            ['agentId', agentId],
            ['target', version.id],
            ['op', holder ? 'move' : 'create'],
            ['expected', holder ?? ''],
          ];
          for (const [key, value] of values) form.set(key, value);
          return updateVersionRef(form);
        }}
      >
        <Field>
          <FieldLabel htmlFor={field}>Name</FieldLabel>
          <Input
            id={field}
            name="name"
            list={`${field}-names`}
            required
            maxLength={64}
            pattern={String.raw`[a-zA-Z0-9][a-zA-Z0-9._\/\-]{0,63}`}
            placeholder="spring-launch"
          />
          <datalist id={`${field}-names`}>
            {Object.keys(named).map((tag) => (
              <option key={tag} value={tag} />
            ))}
          </datalist>
          <FieldDescription>
            Without spaces. A name that another version has moves to this one.
          </FieldDescription>
        </Field>
      </EditPanel>
    </>
  );
}

/** Which version this one is set against. */
export function CompareWith({
  agentId,
  right,
  left,
  options,
}: {
  agentId: string;
  right: string;
  left: string;
  options: { value: string; label: string }[];
}) {
  const router = useRouter();
  return (
    <div className="compare-with">
      <span id="compare-with">Compared with</span>
      <ChoiceSelect
        aria-label="Compared with"
        className="w-auto"
        value={left}
        options={options}
        onValueChange={(value) => {
          router.replace(agentLinks.versions(agentId, { left: value, right }), { scroll: false });
        }}
      />
    </div>
  );
}
