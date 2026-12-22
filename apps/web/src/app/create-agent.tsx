'use client';

import { useRef, useState } from 'react';

import { useRouter, useSearchParams } from 'next/navigation';

import { Plus } from 'lucide-react';

import { createAgent } from '@/actions/agents';
import { EditPanel } from '@/components/edit-panel';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { agentLinks } from '@/lib/agent-links';

interface Template {
  id: string;
  title: string;
  mission: string;
}

function setAddress(open: boolean) {
  const url = new URL(window.location.href);
  if (open) url.searchParams.set('new', '1');
  else url.searchParams.delete('new');
  window.history.replaceState(null, '', url);
}

/** A name and a job. Everything else starts with good defaults and is set up on its own page. */
function CreateFields({ templates }: { templates: Template[] }) {
  const [templateId, setTemplateId] = useState('blank');
  const [job, setJob] = useState('');
  const chosen = templates.find(({ id }) => id === templateId);
  // Words the administrator wrote are never replaced by those of a template.
  const own = job.trim() !== '' && !templates.some(({ mission }) => mission === job);
  function choose(template: Template) {
    setTemplateId(template.id);
    if (!own) setJob(template.mission);
  }
  return (
    <>
      <Field>
        <FieldLabel htmlFor="agent-name">Name</FieldLabel>
        <Input
          id="agent-name"
          name="name"
          required
          maxLength={80}
          pattern=".*\\S.*"
          title="A name with at least one letter"
          autoComplete="off"
          placeholder="Sarah"
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="agent-mission">What should it do?</FieldLabel>
        <Textarea
          id="agent-mission"
          name="mission"
          required
          maxLength={2000}
          rows={3}
          value={job}
          onChange={(event) => {
            setJob(event.target.value);
          }}
          placeholder="Answer billing questions, and tell me when somebody needs a person."
        />
        {own && chosen?.mission && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="w-fit"
            onClick={() => {
              setJob(chosen.mission);
            }}
          >
            Use the template’s words
          </Button>
        )}
      </Field>
      <fieldset className="template-choice">
        <legend>Start from a template</legend>
        <div>
          {[
            ...templates.filter(({ id }) => id === 'blank'),
            ...templates.filter(({ id }) => id !== 'blank'),
          ].map((template) => (
            <label key={template.id}>
              <input
                type="radio"
                name="templateId"
                value={template.id}
                checked={templateId === template.id}
                onChange={() => {
                  choose(template);
                }}
              />
              {template.id === 'blank' ? 'None' : template.title}
            </label>
          ))}
        </div>
        <FieldDescription>It brings instructions that you can change later.</FieldDescription>
      </fieldset>
    </>
  );
}

export function CreateAgent({ templates }: { templates: Template[] }) {
  const router = useRouter();
  // The address opens it, so "New agent" works from every page.
  const open = useSearchParams().get('new') === '1';
  const created = useRef(false);
  return (
    <EditPanel
      title="New agent"
      description="It practises first. Nothing it writes goes out until you say so."
      saveLabel="Create agent"
      open={open}
      onOpenChange={(next) => {
        // Going to the new agent closes it, and must not be stopped by a change of address here.
        if (!created.current) setAddress(next);
      }}
      action={async (form) => {
        const result = await createAgent(form);
        if (!result.ok)
          return {
            error:
              'name' in result.errors
                ? 'Give it a name of up to 80 characters.'
                : 'Say what it should do.',
          };
        created.current = true;
        router.push(agentLinks.today(result.agentId));
        return { message: 'Agent created' };
      }}
      trigger={
        <Button>
          <Plus size={16} aria-hidden="true" />
          New agent
        </Button>
      }
    >
      <CreateFields templates={templates} />
    </EditPanel>
  );
}
