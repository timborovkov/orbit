import { saveActionMode } from '@/actions/policy';
import { saveTregAccess, saveTregCredential } from '@/actions/research';
import { revokeCatalogTool, saveTregCaps } from '@/actions/treg-catalog';
import { AccountPanel } from '@/app/ability-panel';
import { AbilityPlace } from '@/app/ability-place';
import { AbilityRow } from '@/app/ability-row';
import { AccessCredentialForms } from '@/app/access-credential-forms';
import { Moment } from '@/app/moment';
import { Price } from '@/app/price';
import { SaveButton } from '@/app/save-button';
import { TregCatalog } from '@/app/treg-catalog';
import { EditRow } from '@/components/edit-row';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import type { FormValues } from '@/lib/form-values';
import type { assignedCatalog, recentTregActivity } from '@/lib/server/treg-catalog';
import { startingTools } from '@/lib/starting-tools';
import { sharedPrice } from '@/lib/tool-prices';
import { isTregOperation, type TregKeySource, tregOperations } from '@/lib/treg';

type Activity = Awaited<ReturnType<typeof recentTregActivity>>;
type Grant = Awaited<ReturnType<typeof assignedCatalog>>[number];
type Caps = { day: number | null; month: number | null };

const connections: Record<TregKeySource, { status: string; detail: string }> = {
  agent: { status: 'Connected with its own key', detail: 'Its own Treg key pays.' },
  environment: {
    status: 'Connected with the shared key',
    detail: 'Add a key here to bill this agent separately.',
  },
  missing: { status: 'Not connected', detail: 'These lookups need a key from your Treg account.' },
};

const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;

function capsLine({ day, month }: Caps) {
  const caps = [
    day !== null && `${dollars(day)} a day`,
    month !== null && `${dollars(month)} a month`,
  ].filter(Boolean);
  return caps.length ? caps.join(', ') : 'No limit';
}

/** Lookups that are free up to a daily limit, and what the agent may spend beyond it. */
export function LookupsPlace({
  agentId,
  activity,
  caps,
  grants,
  revision,
  enabledTools,
  asksFirst,
  workspaceAsksFirst,
  keySource,
}: {
  agentId: string;
  activity: Activity;
  caps: Caps;
  grants: Grant[];
  revision: number;
  enabledTools: string[];
  asksFirst: string[];
  workspaceAsksFirst: string[];
  keySource: TregKeySource;
}) {
  const suggested = enabledTools.filter(isTregOperation);
  const asks = new Set(asksFirst);
  const workspaceAsks = new Set(workspaceAsksFirst);
  const missing = keySource === 'missing';
  const using = suggested.length + grants.length > 0;
  const unused =
    !using && !activity.length && caps.day === null && caps.month === null && keySource !== 'agent';
  const access: FormValues = [
    ['agentId', agentId],
    ['revision', String(revision)],
  ];
  return (
    <AbilityPlace
      id="lookups"
      title="Lookups"
      unused={unused ? 'Company and people data, with free lookups each day' : undefined}
      panels={['lookups-key']}
      status={
        <>
          <span data-problem={(missing && using) || undefined}>
            {connections[keySource].status}
          </span>{' '}
          <Price of={sharedPrice(Object.keys(tregOperations))} />
        </>
      }
      action={
        <AccountPanel
          id="lookups-key"
          label={missing ? 'Connect' : 'Key'}
          title="Treg key"
          description={connections[keySource].detail}
        >
          <AccessCredentialForms
            agentId={agentId}
            hasAgentCredential={keySource === 'agent'}
            credentialAction={saveTregCredential}
            placeholder="Enter a Treg team key for this agent"
            credentialLabel="Treg API key"
          />
        </AccountPanel>
      }
    >
      {Object.entries(tregOperations).map(([id, label]) => (
        <AbilityRow
          key={id}
          id={id}
          title={label}
          choice={{
            value: String(suggested.some((tool) => tool === id)),
            options: [
              { value: 'false', label: 'Off' },
              { value: 'true', label: 'On', values: [['tools', id]] },
            ],
            name: 'enabled',
            values: [
              ...access,
              // The save replaces the whole list, so the other lookups travel with it.
              ...suggested
                .filter((tool) => tool !== id)
                .map((tool): [string, string] => ['tools', tool]),
            ],
            action: saveTregAccess,
          }}
        />
      ))}
      {grants.map((grant) => (
        <GrantRow
          key={grant.id}
          agentId={agentId}
          grant={grant}
          access={access}
          asks={asks.has(grant.id)}
          workspaceAsks={workspaceAsks.has(grant.id)}
        />
      ))}
      <AbilityRow
        id="lookups-catalog"
        title="Add another lookup"
        description="Everything Treg offers, and your team’s own."
      >
        <TregCatalog agentId={agentId} revision={revision} />
      </AbilityRow>
      <CapsRow caps={caps} access={access} />
      {activity.length > 0 && <RecentRow agentId={agentId} activity={activity} />}
    </AbilityPlace>
  );
}

/** A lookup that was added from the catalog. One that changes something can ask first. */
function GrantRow({
  agentId,
  grant,
  access,
  asks,
  workspaceAsks,
}: {
  agentId: string;
  grant: Grant;
  access: FormValues;
  asks: boolean;
  workspaceAsks: boolean;
}) {
  const mode = asks ? 'ask' : 'auto';
  const writes = grant.effect === 'write';
  return (
    <AbilityRow
      id={grant.id}
      title={grant.title}
      description={writes ? 'Changes something.' : 'Only looks something up.'}
      line={
        writes && !asks && workspaceAsks
          ? 'Asks first, as this workspace requires'
          : `From ${grant.provider}`
      }
      choice={
        writes
          ? {
              value: mode,
              options: [
                { value: 'ask', label: 'Ask me first' },
                {
                  value: 'auto',
                  label: 'By itself',
                  confirm: 'It changes something outside Orbit without asking.',
                },
              ],
              name: 'choice',
              values: [
                ['agentId', agentId],
                ['type', grant.id],
                ['was', mode],
              ],
              action: saveActionMode,
            }
          : undefined
      }
    >
      <p className="muted wrap-anywhere">
        {grant.method} {grant.path}
      </p>
      <SaveButton
        action={revokeCatalogTool}
        label="Remove lookup"
        confirm="The agent can no longer use it. You can add it again later."
        values={[...access, ['id', grant.id]]}
      />
    </AbilityRow>
  );
}

function CapsRow({ caps, access }: { caps: Caps; access: FormValues }) {
  return (
    <EditRow
      label="Spending limit"
      value={capsLine(caps)}
      unset={caps.day === null && caps.month === null}
      description="For what Treg charges beyond its free calls, web searches and page reads included. Leave it empty for no limit, or enter 0 to use only free calls."
      values={access}
      action={saveTregCaps}
    >
      <div className="field-pair">
        {(['day', 'month'] as const).map((period) => {
          const cap = caps[period];
          return (
            <Field key={period}>
              <FieldLabel htmlFor={`lookups-${period}`}>
                {period === 'day' ? 'Per day ($)' : 'Per month ($)'}
              </FieldLabel>
              <Input
                id={`lookups-${period}`}
                type="number"
                inputMode="decimal"
                min={0}
                step={0.01}
                max={1_000_000}
                name={period}
                defaultValue={cap === null ? '' : cap / 100}
                placeholder="No limit"
              />
            </Field>
          );
        })}
      </div>
    </EditRow>
  );
}

function RecentRow({ agentId, activity }: { agentId: string; activity: Activity }) {
  return (
    <AbilityRow
      id="lookups-recent"
      title="Recent lookups"
      line={
        <>
          Last one <Moment at={activity[0].at} as="distance" />
        </>
      }
    >
      <ul className="lookup-calls" role="list">
        {activity.map((call) => (
          <li key={call.id}>
            <p>
              <strong>{startingTools[call.operation] ?? call.operation}</strong>{' '}
              <span className="muted">
                {call.status} ·{' '}
                {call.charged === null
                  ? 'Cost not confirmed yet'
                  : `$${(call.charged / 1_000_000).toFixed(4)}`}{' '}
                · <Moment at={call.at} as="distance" />
              </span>
            </p>
            {call.excerpt && <pre>{call.excerpt}</pre>}
            {call.media && (
              <a
                className="person-source-link"
                href={`/agents/${agentId}/treg/${call.id}`}
                download
              >
                Download result
              </a>
            )}
          </li>
        ))}
      </ul>
    </AbilityRow>
  );
}
