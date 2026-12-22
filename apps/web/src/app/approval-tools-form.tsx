'use client';

import { useState } from 'react';

import { saveApprovalTools } from '@/actions/policy';
import { WorkspaceForm } from '@/app/workspace-form';
import { ChoiceSelect } from '@/components/ui/choice-select';
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from '@/components/ui/input-group';
import { Switch } from '@/components/ui/switch';
import { proposalTypes } from '@/lib/policy/scopes';

const actionLabels: Record<string, string> = {
  reply: 'Answer someone',
  like: 'Like a post',
  repost: 'Repost',
  follow: 'Follow an account',
  bookmark: 'Bookmark a post',
  introduce: 'Introduce two people',
  escalate: 'Hand over to a person',
  'x.reply': 'Answer someone on X',
  'x.engage': 'Join a conversation on X',
  'x.post': 'Post on X',
  'x_dm.reply': 'Answer a private message on X',
  'x.follow': 'Follow on X',
  'x.unfollow': 'Unfollow on X',
  'email.send': 'Send an email reply',
};

/** What it sends comes first. The rest are steps it takes along the way. */
const groups = [
  { title: 'On its channels', includes: (type: string) => type.includes('.') },
  { title: 'Everything else', includes: (type: string) => !type.includes('.') },
];

export function ApprovalToolsForm({
  agentId,
  configurationVersion,
  approvalTools,
  approvalExpiresAfterHours,
  approvalOnReject,
  approvalSpendCents,
  channelActions,
}: {
  agentId: string;
  configurationVersion: number;
  approvalTools: string[];
  approvalExpiresAfterHours: number | null;
  approvalOnReject: 'continue' | 'end';
  approvalSpendCents: number | null;
  channelActions: { type: string; label: string }[];
}) {
  const tools = [
    ...channelActions.map(({ type, label }) => ({ type, label: actionLabels[type] ?? label })),
    ...proposalTypes.map((type) => ({ type, label: actionLabels[type] })),
  ];
  const [checked, setChecked] = useState<Record<string, boolean>>(() => {
    const initial = new Set(approvalTools);
    return Object.fromEntries(tools.map(({ type }) => [type, initial.has(type)]));
  });
  const spendDollars = approvalSpendCents === null ? '' : String(approvalSpendCents / 100);

  return (
    <WorkspaceForm
      action={saveApprovalTools}
      label="Save rules"
      saveState
      saveHint="Applies from the next action."
    >
      <input type="hidden" name="agentId" value={agentId} />
      <input type="hidden" name="configurationVersion" value={configurationVersion} />
      {tools.map(({ type: tool }) =>
        checked[tool] ? (
          <input key={`hidden-${tool}`} type="hidden" name="tool" value={tool} />
        ) : null,
      )}
      {groups.map((group) => (
        <FieldSet key={group.title}>
          <FieldLegend variant="label">{group.title}</FieldLegend>
          <FieldGroup className="approval-tool-list gap-0" data-slot="checkbox-group">
            {tools
              .filter(({ type }) => group.includes(type))
              .map(({ type: tool, label }) => {
                const id = `approval-tool-${tool}`;
                return (
                  <Field key={tool} orientation="horizontal" className="approval-tool-row">
                    <div className="approval-tool-copy">
                      <FieldLabel htmlFor={id} className="font-medium">
                        {label}
                      </FieldLabel>
                    </div>
                    <Switch
                      id={id}
                      checked={checked[tool]}
                      onCheckedChange={(value) => {
                        setChecked((previous) => ({ ...previous, [tool]: value }));
                      }}
                      aria-label={label}
                    />
                  </Field>
                );
              })}
          </FieldGroup>
        </FieldSet>
      ))}

      <details className="form-disclosure">
        <summary>Money, waiting time and what a no means</summary>
        <div className="form-disclosure-body">
          <Field>
            <FieldLabel htmlFor="approval-spend">Ask me once it has spent, today</FieldLabel>
            <InputGroup className="approval-spend-field max-w-[240px]">
              <InputGroupAddon align="inline-start" className="text-muted-foreground">
                <InputGroupText aria-hidden="true">$</InputGroupText>
              </InputGroupAddon>
              <InputGroupInput
                id="approval-spend"
                aria-describedby="approval-spend-help"
                max={1_000_000}
                name="approvalSpendDollars"
                type="number"
                inputMode="decimal"
                min={0.01}
                step={0.01}
                defaultValue={spendDollars}
                placeholder="Optional"
                className="approval-spend-input border-0 bg-transparent shadow-none focus-visible:border-0 focus-visible:ring-0"
              />
            </InputGroup>
            <FieldDescription id="approval-spend-help">
              From then on, everything it sends needs your approval for the rest of the day.
            </FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="approval-expiry">Say no for me after (hours)</FieldLabel>
            <Input
              id="approval-expiry"
              aria-describedby="approval-expiry-help"
              name="approvalExpiresAfterHours"
              type="number"
              inputMode="numeric"
              min={1}
              max={720}
              defaultValue={approvalExpiresAfterHours ?? undefined}
              placeholder="Optional"
              className="max-w-[240px] m-0"
            />
            <FieldDescription id="approval-expiry-help">
              Leave this empty to let requests wait for you.
            </FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="approval-on-reject">When I say no</FieldLabel>
            <ChoiceSelect
              id="approval-on-reject"
              name="approvalOnReject"
              defaultValue={approvalOnReject}
              options={[
                { value: 'continue', label: 'Carry on, knowing you said no' },
                { value: 'end', label: 'Stop working on it' },
              ]}
            />
          </Field>
        </div>
      </details>
    </WorkspaceForm>
  );
}
