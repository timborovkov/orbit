'use client';

import { useRef, useState, useTransition } from 'react';

import { Plug, Plus } from 'lucide-react';

import { removeMcpConnection } from '@/actions/mcp';
import { LibraryFilter, useLibraryFilter } from '@/components/library-filter';
import { LibraryRowMenu } from '@/components/library-row-menu';
import { LibraryEmpty, LibraryPageHeading, LibraryTable } from '@/components/library-table';
import { McpConnectionForm } from '@/components/mcp-connection-form';
import { emptyMcpEditor, type McpEditorState } from '@/components/mcp-editor-state';
import { type AgentOption, OpenAgentMenu } from '@/components/open-agent-menu';
import { TermHint } from '@/components/term-hint';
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { formatShortTimestamp } from '@/lib/format';
import type { McpAllowedTool } from '@/lib/mcp-allowlist';

export interface McpListItem {
  id: string;
  name: string;
  url: string;
  transport: 'http' | 'sse';
  toolAllowlist: McpAllowedTool[] | null;
  hasHeaders: boolean;
  agentCount: number;
  updatedAt: string;
}

export function McpLibrary({ items, agents }: { items: McpListItem[]; agents: AgentOption[] }) {
  const filter = useLibraryFilter();
  const visible = items.filter((connection) =>
    filter.matches(connection.agentCount, [
      connection.name,
      connection.url,
      connection.transport,
      ...(connection.toolAllowlist ?? []).map((tool) => tool.name),
    ]),
  );
  const [open, setOpen] = useState(false);
  const [editor, setEditor] = useState<McpEditorState>(emptyMcpEditor);
  const [pending, startTransition] = useTransition();
  const [deleting, setDeleting] = useState<McpListItem | null>(null);
  const [deletePending, startDelete] = useTransition();
  const slugRef = useRef<HTMLInputElement>(null);

  const dialogTrigger = useRef<HTMLElement | null>(null);

  function openCreate() {
    setEditor(emptyMcpEditor());
    setOpen(true);
  }

  function openEdit(connection: McpListItem) {
    const tools = connection.toolAllowlist ?? [];
    setEditor({
      connectionId: connection.id,
      name: connection.name,
      url: connection.url,
      transport: connection.transport,
      tools,
      headers: [{ id: crypto.randomUUID(), key: '', value: '' }],
      clearHeaders: false,
      hasHeaders: connection.hasHeaders,
      discovered: tools.map((tool) => tool.name),
    });
    setOpen(true);
  }

  return (
    <>
      <LibraryPageHeading
        title="MCP connections"
        description={
          <>
            Connect shared tool servers and manage which agents can use them. Tool calls follow{' '}
            <TermHint hint="The policy gateway checks each tool call against the agent's permissions and approval rules.">
              Orbit&apos;s safety rules
            </TermHint>
            .
          </>
        }
        action={
          <Button
            type="button"
            onClick={(event) => {
              dialogTrigger.current = event.currentTarget;
              openCreate();
            }}
          >
            <Plus size={16} aria-hidden="true" />
            New connection
          </Button>
        }
      />

      <div className="library-tools">
        {items.length > 0 && (
          <LibraryFilter
            filter={filter}
            label="Search connections"
            shown={visible.length}
            total={items.length}
          />
        )}
        <OpenAgentMenu agents={agents} section="mcp" />
      </div>

      {!items.length ? (
        <LibraryEmpty
          icon={<Plug />}
          title="No MCP connections yet"
          description="Register a shared HTTP or SSE server, choose which tools agents may see, then open an agent's Access → MCP to attach the connection."
        />
      ) : !visible.length ? (
        <LibraryEmpty title="No matches" description="Try another search or clear the filters." />
      ) : (
        <>
          <LibraryTable columns={['Connection', 'Agents', 'Updated']}>
            {visible.map((connection) => (
              <tr key={connection.id}>
                <td>
                  <button
                    type="button"
                    className="library-primary library-edit-title"
                    aria-label={`Edit ${connection.name}`}
                    onClick={(event) => {
                      dialogTrigger.current = event.currentTarget;
                      openEdit(connection);
                    }}
                  >
                    {connection.name}
                  </button>
                  <div className="library-secondary">
                    {connection.transport.toUpperCase()} · {connection.url}
                    {connection.hasHeaders ? ' · Headers set' : ''}
                    {connection.toolAllowlist?.length
                      ? ` · ${connection.toolAllowlist.length} tool${connection.toolAllowlist.length === 1 ? '' : 's'}`
                      : ' · All tools'}
                  </div>
                </td>
                <td>
                  <span className="library-meta">
                    {connection.agentCount} agent{connection.agentCount === 1 ? '' : 's'}
                  </span>
                </td>
                <td>
                  <span className="library-meta">{formatShortTimestamp(connection.updatedAt)}</span>
                </td>
                <td>
                  <LibraryRowMenu
                    title={connection.name}
                    onEdit={(trigger) => {
                      dialogTrigger.current = trigger;
                      openEdit(connection);
                    }}
                    onDelete={() => setDeleting(connection)}
                  />
                </td>
              </tr>
            ))}
          </LibraryTable>

          <ul className="library-card-list">
            {visible.map((connection) => (
              <li key={connection.id} className="library-card">
                <div className="library-card-copy">
                  <button
                    type="button"
                    className="library-primary library-edit-title"
                    aria-label={`Edit ${connection.name}`}
                    onClick={(event) => {
                      dialogTrigger.current = event.currentTarget;
                      openEdit(connection);
                    }}
                  >
                    {connection.name}
                  </button>
                  <div className="library-secondary">
                    {connection.transport.toUpperCase()} · {connection.url}
                  </div>
                  <div className="library-meta">
                    {connection.agentCount} agent{connection.agentCount === 1 ? '' : 's'}
                    {connection.hasHeaders ? ' · Headers set' : ''}
                    {connection.toolAllowlist?.length
                      ? ` · ${connection.toolAllowlist.length} tools`
                      : ' · All tools'}{' '}
                    · {formatShortTimestamp(connection.updatedAt)}
                  </div>
                </div>
                <LibraryRowMenu
                  title={connection.name}
                  onEdit={(trigger) => {
                    dialogTrigger.current = trigger;
                    openEdit(connection);
                  }}
                  onDelete={() => setDeleting(connection)}
                />
              </li>
            ))}
          </ul>
        </>
      )}

      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (pending) return;
          setOpen(next);
        }}
      >
        <DialogContent
          className="form-dialog form-dialog-medium"
          showCloseButton={!pending}
          onPointerDownOutside={(event) => {
            event.preventDefault();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            dialogTrigger.current?.focus();
          }}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            slugRef.current?.focus({ preventScroll: true });
          }}
        >
          <DialogHeader className="form-dialog-header">
            <DialogTitle>{editor.connectionId ? 'Edit connection' : 'New connection'}</DialogTitle>
            <DialogDescription>
              Auth header values are write-only. Existing secrets are never shown back.
            </DialogDescription>
          </DialogHeader>
          <McpConnectionForm
            editor={editor}
            setEditor={setEditor}
            pending={pending}
            startTransition={startTransition}
            slugRef={slugRef}
            onCancel={() => {
              setOpen(false);
            }}
            onSaved={() => {
              setOpen(false);
              setEditor(emptyMcpEditor());
            }}
          />
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={Boolean(deleting)}
        onOpenChange={(next) => {
          if (deletePending) return;
          if (!next) setDeleting(null);
        }}
      >
        <AlertDialogContent className="library-alert-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete connection?</AlertDialogTitle>
            <AlertDialogDescription>
              Delete “{deleting?.name}”? Attached agents lose these tools on their next run.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deletePending}>Cancel</AlertDialogCancel>
            <Button
              type="button"
              variant="destructive"
              disabled={deletePending || !deleting}
              onClick={() => {
                const connection = deleting;
                if (!connection) return;
                startDelete(async () => {
                  const data = new FormData();
                  data.set('connectionId', connection.id);
                  await removeMcpConnection(data);
                  setDeleting(null);
                });
              }}
            >
              {deletePending ? 'Deleting…' : 'Delete'}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
