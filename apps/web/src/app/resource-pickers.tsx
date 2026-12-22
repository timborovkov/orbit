'use client';

import { useState } from 'react';

import Link from 'next/link';

import { saveAgentSkills } from '@/actions/skills';
import { WorkspaceForm } from '@/app/workspace-form';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from '@/components/ui/field';

export function SkillPicker({
  agentId,
  skills,
  selectedIds,
}: {
  agentId: string;
  skills: { id: string; name: string; title: string; description: string; version: number }[];
  selectedIds: string[];
}) {
  const [checked, setChecked] = useState<Record<string, boolean>>(() => {
    const selected = new Set(selectedIds);
    return Object.fromEntries(skills.map((skill) => [skill.id, selected.has(skill.id)]));
  });

  return (
    <section id="skills" className="access-workbench">
      <div className="editor-section-heading">
        <h2>Skills</h2>
        <p className="muted">
          How-to guides you share between agents. The agent opens one when its work calls for it.
        </p>
      </div>
      {!skills.length ? (
        <p className="muted">
          There are no skills yet. <Link href="/skills">Write the first one</Link>
        </p>
      ) : (
        <WorkspaceForm action={saveAgentSkills} label="Save skills" saveState>
          <input type="hidden" name="agentId" value={agentId} />
          {skills.map((skill) =>
            checked[skill.id] ? (
              <input key={`hidden-${skill.id}`} type="hidden" name="skillId" value={skill.id} />
            ) : null,
          )}
          <FieldSet>
            <FieldLegend className="sr-only">Skills</FieldLegend>
            <FieldGroup className="approval-tool-list gap-0" data-slot="checkbox-group">
              {skills.map((skill) => {
                const id = `skill-${skill.id}`;
                return (
                  <Field key={skill.id} orientation="horizontal" className="approval-tool-row">
                    <div className="approval-tool-copy">
                      <FieldLabel htmlFor={id} className="font-medium">
                        {skill.title}
                      </FieldLabel>
                      <FieldDescription className="text-pretty">
                        {skill.description}
                      </FieldDescription>
                    </div>
                    <Checkbox
                      id={id}
                      checked={checked[skill.id]}
                      onCheckedChange={(value) => {
                        setChecked((previous) => ({
                          ...previous,
                          [skill.id]: value === true,
                        }));
                      }}
                      aria-label={skill.title}
                    />
                  </Field>
                );
              })}
            </FieldGroup>
          </FieldSet>
        </WorkspaceForm>
      )}
    </section>
  );
}
