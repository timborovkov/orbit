'use client';

import { useRef, useState, useTransition } from 'react';

import { useRouter } from 'next/navigation';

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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/components/ui/toast';

const empty = {
  name: '',
  mission: '',
  templateId: 'blank',
  customMission: false,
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

export function CreateAgent({ templates }: { templates: Template[] }) {
  const router = useRouter();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const missionInput = useRef<HTMLTextAreaElement>(null);
  const [form, setForm] = useState(empty);
  const [pending, startTransition] = useTransition();
  function close() {
    setOpen(false);
  }
  const selectedTemplate = templates.find((item) => item.id === form.templateId);
  const preview = previewFields.filter(([, key]) => selectedTemplate?.[key].trim());
  const nameInvalid = Boolean(form.errors.name?.length);
  const missionInvalid = Boolean(form.errors.mission?.length);
  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (pending) return;
        if (nextOpen) setForm(empty);
        setOpen(nextOpen);
      }}
    >
      <DialogTrigger asChild>
        <Button>
          <Plus size={16} aria-hidden="true" />
          Create agent
        </Button>
      </DialogTrigger>
      <DialogContent
        className="form-dialog"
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
            Start with a name and a mission. In Shadow mode the agent can prepare responses without
            sending them.
          </DialogDescription>
        </DialogHeader>
        <form
          className="form-dialog-form"
          noValidate
          action={(data) => {
            const errors: typeof empty.errors = {};
            const name = form.name.trim();
            const mission = form.mission.trim();
            if (!name || name.length > 80) errors.name = ['Invalid name'];
            if (!mission || mission.length > 2000) errors.mission = ['Invalid mission'];
            if (errors.name || errors.mission) {
              setForm((previous) => ({ ...previous, error: '', errors }));
              if (errors.name) nameInput.current?.focus();
              else missionInput.current?.focus();
              return;
            }
            startTransition(async () => {
              setForm((previous) => ({ ...previous, error: '', errors: {} }));
              try {
                const result = await createAgent(data);
                if (result.ok) {
                  close();
                  setForm(empty);
                  toast('Created');
                  router.push(`/agents/${result.agentId}?onboarding=model`);
                } else {
                  setForm((previous) => ({ ...previous, errors: result.errors }));
                  if (result.errors.name?.length) nameInput.current?.focus();
                  else missionInput.current?.focus();
                }
              } catch {
                setForm((previous) => ({
                  ...previous,
                  error:
                    'Unable to create agent. Your entries are kept. Check your connection and try again.',
                }));
              }
            });
          }}
        >
          <fieldset aria-disabled={pending} className="form-dialog-body">
            <FieldGroup className="form-fields">
              <Field>
                <FieldLabel htmlFor="agent-template">Template</FieldLabel>
                <input type="hidden" name="templateId" value={form.templateId} />
                <Select
                  value={form.templateId}
                  disabled={pending}
                  onValueChange={(value) => {
                    const template = templates.find((item) => item.id === value);
                    setForm((previous) => ({
                      ...previous,
                      templateId: value,
                      mission: previous.customMission
                        ? previous.mission
                        : (template?.mission ?? ''),
                    }));
                  }}
                >
                  <SelectTrigger
                    id="agent-template"
                    className="w-full"
                    aria-label="Template"
                    aria-describedby="agent-template-hint"
                  >
                    <SelectValue placeholder="Choose a template" />
                  </SelectTrigger>
                  <SelectContent>
                    {templates.map((template) => (
                      <SelectItem key={template.id} value={template.id}>
                        {template.title}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FieldDescription id="agent-template-hint">
                  A template supplies a starting mission, voice and instructions. You can edit them
                  later.
                </FieldDescription>
              </Field>
              <Field data-invalid={nameInvalid || undefined}>
                <FieldLabel htmlFor="agent-name">
                  Name <span className="field-required">Required</span>
                </FieldLabel>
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
                <FieldLabel htmlFor="agent-mission">
                  Mission <span className="field-required">Required</span>
                </FieldLabel>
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
                  rows={3}
                  aria-invalid={missionInvalid || undefined}
                  aria-describedby={missionInvalid ? 'mission-error' : 'mission-hint'}
                  className="m-0 min-h-28"
                />
                {missionInvalid ? (
                  <FieldError id="mission-error">
                    Enter a mission with 1–2,000 characters.
                  </FieldError>
                ) : (
                  <FieldDescription id="mission-hint">
                    Describe the outcome this agent should work towards.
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
                    Use template mission
                  </Button>
                )}
              {preview.length > 0 && (
                <details className="form-disclosure">
                  <summary>View template defaults</summary>
                  <dl className="template-preview" aria-label="Template preview">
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
          </fieldset>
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
              {pending ? 'Creating…' : 'Create shadow agent'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
