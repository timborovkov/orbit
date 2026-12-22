'use client';

import { useRef, useState, useTransition } from 'react';

import { useRouter, useSearchParams } from 'next/navigation';

import { Plus, X } from 'lucide-react';

import { createAgent } from '@/actions/agents';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/components/ui/toast';
import { agentLinks } from '@/lib/agent-links';

const empty = {
  name: '',
  mission: '',
  templateId: 'blank',
  customMission: false,
  /** Failed attempts. Each one draws the choices anew, with the chosen one as their default. */
  attempt: 0,
  error: '',
  errors: {} as { name?: string[]; mission?: string[] },
};
type Template = {
  id: string;
  title: string;
  mission: string;
  role: string;
  personality: string;
  instructions: string;
};

const previewFields = [
  ['Role', 'role'],
  ['Personality', 'personality'],
  ['Instructions', 'instructions'],
] as const;

function setAddress(open: boolean) {
  const url = new URL(window.location.href);
  if (open) url.searchParams.set('new', '1');
  else url.searchParams.delete('new');
  window.history.replaceState(null, '', url);
}

export function CreateAgent({ templates }: { templates: Template[] }) {
  const router = useRouter();
  const { toast } = useToast();
  // The address opens it, so "New agent" works from every page.
  const open = useSearchParams().get('new') === '1';
  const nameInput = useRef<HTMLInputElement>(null);
  const missionInput = useRef<HTMLTextAreaElement>(null);
  const [form, setForm] = useState(empty);
  const [pending, startTransition] = useTransition();
  function close() {
    setAddress(false);
    setForm(empty);
  }
  const selectedTemplate = templates.find((item) => item.id === form.templateId);
  // Starting from nothing is the exception, so it comes last.
  const jobs = [
    ...templates.filter(({ id }) => id !== 'blank'),
    ...templates.filter(({ id }) => id === 'blank'),
  ];
  function choose(template: Template) {
    setForm((previous) => ({
      ...previous,
      templateId: template.id,
      mission: previous.customMission ? previous.mission : template.mission,
    }));
  }
  const preview = previewFields.filter(([, key]) => selectedTemplate?.[key].trim());
  const nameInvalid = Boolean(form.errors.name?.length);
  const missionInvalid = Boolean(form.errors.mission?.length);
  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (pending) return;
        if (nextOpen) setAddress(true);
        else close();
      }}
    >
      <DialogTrigger asChild>
        <Button>
          <Plus size={16} aria-hidden="true" />
          New agent
        </Button>
      </DialogTrigger>
      <DialogContent
        className="form-dialog form-dialog-medium"
        showCloseButton={false}
        onPointerDownOutside={(event) => {
          event.preventDefault();
        }}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          nameInput.current?.focus();
        }}
      >
        <DialogHeader className="form-dialog-header">
          <DialogTitle>Create agent</DialogTitle>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Close dialog"
            className="form-dialog-close"
            disabled={pending}
            onClick={close}
          >
            <X size={18} aria-hidden="true" />
          </Button>
          <DialogDescription>
            It starts in practice and sends nothing until you say so. You can change everything
            later.
          </DialogDescription>
        </DialogHeader>
        <form
          className="form-dialog-form"
          noValidate
          action={(data) => {
            // The form resets when this ends, which puts the radio buttons back to the first choice.
            data.set('templateId', form.templateId);
            const errors: typeof empty.errors = {};
            const name = form.name.trim();
            const mission = form.mission.trim();
            if (!name || name.length > 80) errors.name = ['Invalid name'];
            if (!mission || mission.length > 2000) errors.mission = ['Invalid mission'];
            if (errors.name || errors.mission) {
              setForm((previous) => ({
                ...previous,
                attempt: previous.attempt + 1,
                error: '',
                errors,
              }));
              if (errors.name) nameInput.current?.focus();
              else missionInput.current?.focus();
              return;
            }
            startTransition(async () => {
              setForm((previous) => ({ ...previous, error: '', errors: {} }));
              try {
                const result = await createAgent(data);
                if (result.ok) {
                  toast('Created');
                  router.push(agentLinks.today(result.agentId));
                } else {
                  setForm((previous) => ({
                    ...previous,
                    attempt: previous.attempt + 1,
                    errors: result.errors,
                  }));
                  if (result.errors.name?.length) nameInput.current?.focus();
                  else missionInput.current?.focus();
                }
              } catch {
                setForm((previous) => ({
                  ...previous,
                  attempt: previous.attempt + 1,
                  error:
                    'Unable to create agent. Your entries are kept. Check your connection and try again.',
                }));
              }
            });
          }}
        >
          <div className="form-dialog-body">
            <FieldGroup className="form-fields">
              <fieldset key={form.attempt} className="job-choice">
                <legend>What should it do?</legend>
                <div>
                  {jobs.map((template) => (
                    <label key={template.id}>
                      <input
                        type="radio"
                        name="templateId"
                        value={template.id}
                        checked={form.templateId === template.id}
                        disabled={pending}
                        onChange={() => choose(template)}
                      />
                      <span>{template.id === 'blank' ? 'Something else' : template.title}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
              <Field data-invalid={nameInvalid || undefined}>
                <FieldLabel htmlFor="agent-name">Name</FieldLabel>
                <Input
                  ref={nameInput}
                  id="agent-name"
                  name="name"
                  value={form.name}
                  onChange={(e) => {
                    setForm((previous) => ({
                      ...previous,
                      name: e.target.value,
                      errors: { ...previous.errors, name: undefined },
                    }));
                  }}
                  readOnly={pending}
                  maxLength={80}
                  placeholder="e.g. Sarah"
                  aria-required="true"
                  autoComplete="off"
                  aria-invalid={nameInvalid || undefined}
                  aria-describedby={nameInvalid ? 'name-error' : undefined}
                  className="m-0"
                />
                {nameInvalid ? (
                  <FieldError id="name-error">Enter a name with 1–80 characters.</FieldError>
                ) : null}
              </Field>
              <Field data-invalid={missionInvalid || undefined}>
                <FieldLabel htmlFor="agent-mission">Mission</FieldLabel>
                <Textarea
                  ref={missionInput}
                  id="agent-mission"
                  name="mission"
                  value={form.mission}
                  onChange={(e) => {
                    setForm((previous) => ({
                      ...previous,
                      mission: e.target.value,
                      errors: { ...previous.errors, mission: undefined },
                      customMission: true,
                    }));
                  }}
                  readOnly={pending}
                  maxLength={2000}
                  placeholder="Help customers resolve billing questions and flag cases that need a specialist."
                  aria-required="true"
                  rows={4}
                  aria-invalid={missionInvalid || undefined}
                  aria-describedby={missionInvalid ? 'mission-error' : 'mission-hint'}
                  className="writing-area m-0"
                />
                {missionInvalid ? (
                  <FieldError id="mission-error">
                    Enter a mission with 1–2,000 characters.
                  </FieldError>
                ) : (
                  <FieldDescription id="mission-hint">
                    The result you want, in your own words.
                  </FieldDescription>
                )}
              </Field>
              {form.customMission &&
                selectedTemplate?.mission &&
                form.mission !== selectedTemplate.mission && (
                  <Button
                    type="button"
                    variant="outline"
                    className="w-fit"
                    disabled={pending}
                    onClick={() =>
                      setForm((previous) => ({
                        ...previous,
                        mission: selectedTemplate.mission,
                        errors: { ...previous.errors, mission: undefined },
                        customMission: false,
                      }))
                    }
                  >
                    Use the suggested mission
                  </Button>
                )}
              {preview.length > 0 && (
                <details className="form-disclosure">
                  <summary>See the instructions it starts with</summary>
                  <dl className="template-preview" aria-label="What it starts with">
                    {preview.map(([label, key]) => (
                      <div key={key}>
                        <dt>{label}</dt>
                        <dd>{selectedTemplate?.[key]}</dd>
                      </div>
                    ))}
                  </dl>
                </details>
              )}
            </FieldGroup>
          </div>
          <div className="form-dialog-footer">
            {form.error ? (
              <p role="alert" className="form-error">
                {form.error}
              </p>
            ) : null}
            <Button type="button" variant="outline" disabled={pending} onClick={close}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? 'Creating…' : 'Create agent'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
