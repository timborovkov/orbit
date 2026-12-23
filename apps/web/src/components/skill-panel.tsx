'use client';

import { useState } from 'react';

import Link from 'next/link';

import { Plus } from 'lucide-react';

import { removeSkill, saveSkill } from '@/actions/skills';
import { MoreOptions } from '@/app/more-options';
import { ConfirmButton } from '@/components/confirm-button';
import { EditPanel } from '@/components/edit-panel';
import { ListRow } from '@/components/list-row';
import { MarkdownEditor } from '@/components/markdown-editor';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { agentLinks } from '@/lib/agent-links';
import { usedBy } from '@/lib/library-display';
import { slugifyTitle } from '@/lib/slug';

interface Skill {
  id: string;
  name: string;
  title: string;
  description: string;
  body: string;
  agents: { id: string; name: string }[];
}

/** Writes a skill, or changes one for every agent that uses it. */
export function SkillPanel({ skill }: { skill?: Skill }) {
  return (
    <EditPanel
      title={skill ? skill.title : 'New skill'}
      size="wide"
      saveLabel={skill ? 'Save' : 'Create skill'}
      action={async (form) => {
        const result = await saveSkill(form);
        return result.error ? result : { message: skill ? 'Skill saved' : 'Skill created' };
      }}
      trigger={
        skill ? (
          <ListRow title={skill.title} note={skill.description} state={usedBy(skill.agents)} />
        ) : (
          <Button type="button">
            <Plus size={16} aria-hidden="true" />
            Add skill
          </Button>
        )
      }
      aside={
        skill && (
          <ConfirmButton
            title="Delete this skill?"
            description={
              skill.agents.length
                ? `${skill.agents.map(({ name }) => name).join(', ')} can no longer use “${skill.title}”.`
                : `“${skill.title}” is deleted. No agent uses it.`
            }
            confirmLabel="Delete"
            pendingLabel="Deleting…"
            action={removeSkill}
            fields={{ skillId: skill.id }}
          >
            Delete
          </ConfirmButton>
        )
      }
    >
      <SkillFields skill={skill} />
    </EditPanel>
  );
}

function SkillFields({ skill }: { skill?: Skill }) {
  const [title, setTitle] = useState(skill?.title ?? '');
  const [typedName, setTypedName] = useState<string>();
  const [body, setBody] = useState(skill?.body ?? '');
  return (
    <>
      {skill && <input type="hidden" name="skillId" value={skill.id} />}
      <Field>
        <FieldLabel htmlFor="skill-title">Name</FieldLabel>
        <Input
          id="skill-title"
          name="title"
          required
          maxLength={120}
          value={title}
          onChange={(event) => {
            setTitle(event.target.value);
          }}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="skill-description">When to use it</FieldLabel>
        <Textarea
          id="skill-description"
          name="description"
          required
          maxLength={500}
          rows={2}
          defaultValue={skill?.description}
          placeholder="When a customer asks for a refund."
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="skill-body">What to do</FieldLabel>
        <MarkdownEditor
          id="skill-body"
          name="body"
          required
          large
          maxLength={100000}
          value={body}
          onValueChange={setBody}
          placeholder="The steps the agent follows."
        />
      </Field>
      {skill && skill.agents.length > 0 && (
        <p className="list-used-by">
          Used by{' '}
          {skill.agents.map(({ id, name }, index) => (
            <span key={id}>
              {index > 0 && ', '}
              <Link href={agentLinks.brief(id, 'skills')}>{name}</Link>
            </span>
          ))}
        </p>
      )}
      <MoreOptions>
        <Field>
          <FieldLabel htmlFor="skill-name">Short name</FieldLabel>
          <Input
            id="skill-name"
            name="name"
            required
            maxLength={80}
            pattern="[a-z0-9][a-z0-9_\-]{0,79}"
            aria-describedby="skill-name-hint"
            value={typedName ?? skill?.name ?? (title ? slugifyTitle(title) : '')}
            onChange={(event) => {
              setTypedName(event.target.value);
            }}
          />
          <FieldDescription id="skill-name-hint">
            What agents call the skill by. Small letters, digits and hyphens.
          </FieldDescription>
        </Field>
      </MoreOptions>
    </>
  );
}
