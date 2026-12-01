'use client';

import { useRef, useState, useTransition } from 'react';

import { BookOpen, Plus } from 'lucide-react';

import { removeSkill } from '@/actions/skills';
import { LibraryFilter, useLibraryFilter } from '@/components/library-filter';
import { LibraryRowMenu } from '@/components/library-row-menu';
import { LibraryEmpty, LibraryPageHeading, LibraryTable } from '@/components/library-table';
import { type AgentOption, OpenAgentMenu } from '@/components/open-agent-menu';
import { SkillEditorForm } from '@/components/skill-editor-form';
import { emptySkillEditor, type SkillEditorState } from '@/components/skill-editor-state';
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

export interface SkillListItem {
  id: string;
  name: string;
  title: string;
  description: string;
  body: string;
  version: number;
  agentCount: number;
  updatedAt: string;
}

export function SkillsLibrary({
  items,
  agents,
}: {
  items: SkillListItem[];
  agents: AgentOption[];
}) {
  const filter = useLibraryFilter();
  const visible = items.filter((skill) =>
    filter.matches(skill.agentCount, [skill.title, skill.name, skill.description]),
  );
  const [open, setOpen] = useState(false);
  const [editor, setEditor] = useState<SkillEditorState>(emptySkillEditor);
  const [pending, startTransition] = useTransition();
  const [deleting, setDeleting] = useState<SkillListItem | null>(null);
  const [deletePending, startDelete] = useTransition();
  const titleRef = useRef<HTMLInputElement>(null);

  const dialogTrigger = useRef<HTMLElement | null>(null);

  function openCreate() {
    setEditor(emptySkillEditor());
    setOpen(true);
  }

  function openEdit(skill: SkillListItem) {
    setEditor({
      skillId: skill.id,
      name: skill.name,
      title: skill.title,
      description: skill.description,
      body: skill.body,
      slugManual: true,
    });
    setOpen(true);
  }

  return (
    <>
      <LibraryPageHeading
        title="Skills"
        description={
          <>
            Agents see the name and description of each assigned skill. They load its instructions
            when they <TermHint hint="Runtime tool: load_skill">use the skill</TermHint>.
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
            New skill
          </Button>
        }
      />

      <div className="library-tools">
        {items.length > 0 && (
          <LibraryFilter
            filter={filter}
            label="Search skills"
            shown={visible.length}
            total={items.length}
          />
        )}
        <OpenAgentMenu agents={agents} section="skills" />
      </div>

      {!items.length ? (
        <LibraryEmpty
          icon={<BookOpen />}
          title="No skills yet"
          description={
            <>
              Create a reusable skill once, then open an agent&apos;s Access → Skills to attach it.
              The full text loads only when an agent{' '}
              <TermHint hint="Runtime tool: load_skill">opens the skill</TermHint>.
            </>
          }
        />
      ) : !visible.length ? (
        <LibraryEmpty title="No matches" description="Try another search or clear the filters." />
      ) : (
        <>
          <LibraryTable columns={['Skill', 'Agents', 'Updated']}>
            {visible.map((skill) => (
              <tr key={skill.id}>
                <td>
                  <button
                    type="button"
                    className="library-primary library-edit-title"
                    aria-label={`Edit ${skill.title}`}
                    onClick={(event) => {
                      dialogTrigger.current = event.currentTarget;
                      openEdit(skill);
                    }}
                  >
                    {skill.title}
                  </button>
                  <div className="library-secondary">
                    {skill.name} · {skill.description}
                  </div>
                </td>
                <td>
                  <span className="library-meta">
                    {skill.agentCount} agent{skill.agentCount === 1 ? '' : 's'}
                  </span>
                </td>
                <td>
                  <span className="library-meta">
                    v{skill.version} · {formatShortTimestamp(skill.updatedAt)}
                  </span>
                </td>
                <td>
                  <LibraryRowMenu
                    title={skill.title}
                    onEdit={(trigger) => {
                      dialogTrigger.current = trigger;
                      openEdit(skill);
                    }}
                    onDelete={() => setDeleting(skill)}
                  />
                </td>
              </tr>
            ))}
          </LibraryTable>

          <ul className="library-card-list">
            {visible.map((skill) => (
              <li key={skill.id} className="library-card">
                <div className="library-card-copy">
                  <button
                    type="button"
                    className="library-primary library-edit-title"
                    aria-label={`Edit ${skill.title}`}
                    onClick={(event) => {
                      dialogTrigger.current = event.currentTarget;
                      openEdit(skill);
                    }}
                  >
                    {skill.title}
                  </button>
                  <div className="library-secondary">{skill.description}</div>
                  <div className="library-meta">
                    {skill.name} · v{skill.version} · {skill.agentCount} agent
                    {skill.agentCount === 1 ? '' : 's'} · {formatShortTimestamp(skill.updatedAt)}
                  </div>
                </div>
                <LibraryRowMenu
                  title={skill.title}
                  onEdit={(trigger) => {
                    dialogTrigger.current = trigger;
                    openEdit(skill);
                  }}
                  onDelete={() => setDeleting(skill)}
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
          className="form-dialog form-dialog-wide"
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
            titleRef.current?.focus({ preventScroll: true });
          }}
        >
          <DialogHeader className="form-dialog-header">
            <DialogTitle>{editor.skillId ? 'Edit skill' : 'New skill'}</DialogTitle>
            <DialogDescription>
              {editor.skillId
                ? 'Saving content changes bumps the skill version for attached agents.'
                : 'Define a reusable skill once, then attach it to any agent.'}
            </DialogDescription>
          </DialogHeader>
          <SkillEditorForm
            editor={editor}
            setEditor={setEditor}
            pending={pending}
            startTransition={startTransition}
            titleRef={titleRef}
            onCancel={() => {
              setOpen(false);
            }}
            onSaved={() => {
              setOpen(false);
              setEditor(emptySkillEditor());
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
            <AlertDialogTitle>Delete skill?</AlertDialogTitle>
            <AlertDialogDescription>
              Delete “{deleting?.title}”? Attached agents lose access on their next run.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deletePending}>Cancel</AlertDialogCancel>
            <Button
              type="button"
              variant="destructive"
              disabled={deletePending || !deleting}
              onClick={() => {
                const skill = deleting;
                if (!skill) return;
                startDelete(async () => {
                  const data = new FormData();
                  data.set('skillId', skill.id);
                  await removeSkill(data);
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
