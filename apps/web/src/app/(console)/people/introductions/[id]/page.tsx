import Link from 'next/link';
import { notFound } from 'next/navigation';

import { z } from 'zod';

import { saveIntroductionConsent } from '@/actions/introductions';
import { CopyOptInMessage } from '@/app/copy-opt-in-message';
import { DismissIntroductionButton } from '@/app/dismiss-introduction-button';
import { WorkspaceField, WorkspaceSelect } from '@/app/workspace-field';
import { WorkspaceForm } from '@/app/workspace-form';
import { ExternalLink } from '@/components/external-link';
import { PageHeading } from '@/components/page-heading';
import { Badge } from '@/components/ui/badge';
import { FieldGroup } from '@/components/ui/field';
import { agentLinks } from '@/lib/agent-links';
import { formatUtcTimestamp } from '@/lib/format';
import { getIntroduction } from '@/lib/server/introduction-queries';
import { personHref } from '@/lib/server/people-queries';

const consentLabels = {
  waiting: 'Awaiting decision',
  agreed: 'Agreed',
  declined: 'Declined',
  revoked: 'Revoked',
};

type Introduction = NonNullable<Awaited<ReturnType<typeof getIntroduction>>>;

function PartyConsent({
  introductionId,
  party,
  counterpart,
  identitiesCurrent,
  canAgree,
  dismissed,
  disclosureDigest,
}: {
  introductionId: string;
  party: Introduction['parties'][number];
  counterpart: string;
  identitiesCurrent: boolean;
  canAgree: boolean;
  dismissed: boolean;
  disclosureDigest?: string | null;
}) {
  const decisionId = `decision-${party.personId}`;
  const evidenceId = `evidence-${party.personId}`;
  const canRecord =
    !dismissed &&
    (party.decision === 'agreed' || (party.decision === 'waiting' && identitiesCurrent));
  return (
    <section
      className="rounded-lg border border-border p-4 space-y-4"
      aria-labelledby={`party-${party.personId}`}
    >
      <div className="people-control-row">
        <h3 id={`party-${party.personId}`}>
          <Link href={personHref(party.personId)}>{party.name}</Link>
        </h3>
        <Badge variant="secondary">
          {dismissed && party.decision === 'waiting'
            ? 'No decision recorded'
            : consentLabels[party.decision]}
        </Badge>
      </div>
      <div className="space-y-1">
        <p className="muted">Would share with {counterpart}</p>
        <p className="wrap-break-word">
          {party.name} — {party.blurb}
        </p>
      </div>
      {party.evidence && party.updatedAt && (
        <div className="space-y-1">
          <p className="muted">Evidence · {formatUtcTimestamp(party.updatedAt)}</p>
          <p className="wrap-break-word">{party.evidence}</p>
        </div>
      )}
      {canRecord && (
        <WorkspaceForm
          key={party.decision}
          action={saveIntroductionConsent}
          label={party.decision === 'agreed' ? 'Record revocation' : 'Record decision'}
        >
          <input type="hidden" name="introductionId" value={introductionId} />
          <input type="hidden" name="personId" value={party.personId} />
          {disclosureDigest && (
            <input type="hidden" name="disclosureDigest" value={disclosureDigest} />
          )}
          <FieldGroup>
            {party.decision === 'agreed' ? (
              <input type="hidden" name="decision" value="revoked" />
            ) : (
              <WorkspaceSelect
                id={decisionId}
                name="decision"
                label="Decision"
                initialValue=""
                options={[
                  ...(canAgree ? [{ value: 'agreed', label: 'Agreed' }] : []),
                  { value: 'declined', label: 'Declined' },
                ]}
              />
            )}
            <WorkspaceField
              id={evidenceId}
              name="evidence"
              label="Evidence reference"
              description="Reference the decision on these exact details."
              maxLength={1000}
              required
            />
          </FieldGroup>
        </WorkspaceForm>
      )}
    </section>
  );
}

function IntroductionSource({ introduction }: { introduction: Introduction }) {
  return (
    <>
      <section className="space-y-2" aria-labelledby="introduction-rationale">
        <h2 id="introduction-rationale">Why this match</h2>
        <p className="muted">
          Proposed by {introduction.agentName} ·{' '}
          <Link
            className="person-source-link"
            href={
              introduction.runId
                ? agentLinks.run(introduction.agentId, introduction.runId)
                : agentLinks.today(introduction.agentId)
            }
          >
            {introduction.runId ? 'View run' : 'View agent'}
          </Link>
        </p>
        <p className="wrap-break-word">{introduction.rationale}</p>
      </section>
      {introduction.sourcePost && (
        <section className="space-y-2" aria-labelledby="introduction-source-post">
          <h2 id="introduction-source-post">Original X post</h2>
          <blockquote className="approvals-preview">{introduction.sourcePost.text}</blockquote>
          {introduction.sourcePost.href && (
            <ExternalLink className="person-source-link" href={introduction.sourcePost.href}>
              View original X post
            </ExternalLink>
          )}
        </section>
      )}
      {introduction.privateOptInMessage && introduction.canLinkFounderEmail && (
        <section className="space-y-2" aria-labelledby="introduction-founder-email">
          <h2 id="introduction-founder-email">Ask the founder privately</h2>
          <CopyOptInMessage message={introduction.privateOptInMessage} />
          <p className="muted">
            A reply expresses interest. Record consent once both people can review the exact email
            below.
          </p>
          <Link
            className="person-source-link"
            href={`${personHref(introduction.parties[0].personId)}/link-email?introduction=${introduction.id}`}
          >
            Link eligible email
          </Link>
        </section>
      )}
    </>
  );
}

function Dismissal({ introduction }: { introduction: Introduction }) {
  if (introduction.dismissedAt) {
    return (
      <p className="muted wrap-break-word">
        Dismissed by {introduction.dismissedBy} · {formatUtcTimestamp(introduction.dismissedAt)}
      </p>
    );
  }
  return introduction.canDismiss ? (
    <DismissIntroductionButton introductionId={introduction.id} />
  ) : null;
}

export default async function IntroductionPage({ params }: { params: Promise<{ id: string }> }) {
  const parsed = z.uuid().safeParse((await params).id);
  if (!parsed.success) notFound();
  const introduction = await getIntroduction(parsed.data);
  if (!introduction) notFound();
  return (
    <>
      <PageHeading
        title={introduction.parties.map(({ name }) => name).join(' and ')}
        trail={[{ href: '/people/introductions', label: 'Introductions' }]}
        action={
          <Badge
            variant={
              introduction.blockedReason && !introduction.canLinkFounderEmail
                ? 'destructive'
                : 'outline'
            }
          >
            {introduction.status}
          </Badge>
        }
      />
      {introduction.blockedReason && <p>{introduction.blockedReason}</p>}
      <IntroductionSource introduction={introduction} />
      <section className="space-y-4" aria-labelledby="introduction-scope">
        <h2 id="introduction-scope">Disclosure and consent</h2>
        {introduction.legacy && (
          <p className="muted">
            Review only. A new proposal requires fresh consent to share email addresses.
          </p>
        )}
        {introduction.emailPreview && (
          <div className="space-y-2">
            <p className="wrap-break-word">To {introduction.emailPreview.to.join(', ')}</p>
            <p className="wrap-break-word">Subject {introduction.emailPreview.subject}</p>
            <blockquote className="approvals-preview">{introduction.emailPreview.draft}</blockquote>
            <p className="muted">Both participants will see both email addresses.</p>
          </div>
        )}
        <div className="grid gap-4 md:grid-cols-2">
          {introduction.parties.map((party, i) => (
            <PartyConsent
              key={party.personId}
              party={party}
              counterpart={introduction.parties[1 - i].name}
              identitiesCurrent={introduction.identitiesCurrent}
              canAgree={introduction.canAgree}
              dismissed={Boolean(introduction.dismissedAt)}
              disclosureDigest={introduction.disclosureDigest}
              introductionId={introduction.id}
            />
          ))}
        </div>
      </section>
      {introduction.delivery && (
        <section className="space-y-2" aria-labelledby="introduction-delivery">
          <h2 id="introduction-delivery">Email delivery</h2>
          <p className="capitalize">{introduction.delivery.status}</p>
          {introduction.delivery.reason && <p>{introduction.delivery.reason}</p>}
          {introduction.delivery.providerMessageId && (
            <p className="wrap-break-word">
              Resend message ID {introduction.delivery.providerMessageId}
            </p>
          )}
        </section>
      )}
      {introduction.draft && (
        <section className="space-y-3" aria-labelledby="introduction-draft">
          <h2 id="introduction-draft">Introduction draft</h2>
          {!introduction.emailPreview && (
            <blockquote className="approvals-preview">{introduction.draft}</blockquote>
          )}
          {introduction.reviewStatus === 'approved' && (
            <p className="muted">Administrator approved the draft.</p>
          )}
          <Link className="person-source-link" href={`/approvals?agent=${introduction.agentId}`}>
            View in Approvals
          </Link>
        </section>
      )}
      <Dismissal introduction={introduction} />
    </>
  );
}
