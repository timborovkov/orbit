'use client';

import { useState, useTransition } from 'react';

import { Archive } from 'lucide-react';

import { setAgentArchived } from '@/actions/lifecycle';
import { SettingRow } from '@/components/setting-row';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/toast';

const lost = 'Unable to save. Check your connection and try again.';

/** Puts an agent away for good or for now, after asking. */
export function ArchiveAgentRow({ agentId, name }: { agentId: string; name: string }) {
  const { toast } = useToast();
  const [asking, setAsking] = useState(false);
  const [refusal, setRefusal] = useState<string>();
  const [pending, startTransition] = useTransition();

  function archive() {
    startTransition(async () => {
      setRefusal(undefined);
      try {
        const result = await setAgentArchived(agentId, true);
        if (result.error) {
          setRefusal(result.error);
          return;
        }
        startTransition(() => {
          setAsking(false);
        });
        toast(`${name}: Archived`);
      } catch {
        setRefusal(lost);
      }
    });
  }

  return (
    <>
      <SettingRow
        label="Archive"
        value="Stop it and take it out of your lists"
        onClick={() => {
          setRefusal(undefined);
          setAsking(true);
        }}
      />
      <AlertDialog
        open={asking}
        onOpenChange={(open) => {
          if (!pending) setAsking(open);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Archive {name}?</AlertDialogTitle>
            <AlertDialogDescription>
              It stops, and work that is waiting is cancelled. Its history is kept, and you can
              restore it from All agents.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {refusal && (
            <p role="alert" className="form-error">
              {refusal}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <Button type="button" variant="destructive" disabled={pending} onClick={archive}>
              {pending ? 'Archiving…' : 'Archive'}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** Says on every page of an archived agent why it does nothing, with the way back. */
export function ArchivedNotice({ agentId, name }: { agentId: string; name: string }) {
  const { toast } = useToast();
  const [pending, startTransition] = useTransition();

  function restore() {
    startTransition(async () => {
      try {
        const result = await setAgentArchived(agentId, false);
        if (result.error) toast(result.error, { variant: 'error' });
        else toast(`${name}: Restored`);
      } catch {
        toast(lost, { variant: 'error' });
      }
    });
  }

  return (
    <div className="workspace-notice" role="status">
      <Archive size={16} aria-hidden="true" />
      <p>{name} is archived and does nothing. Restored, it stays stopped until you start it.</p>
      <Button type="button" size="sm" variant="outline" disabled={pending} onClick={restore}>
        {pending ? 'Restoring…' : 'Restore'}
      </Button>
    </div>
  );
}
