import Link from 'next/link';
import { notFound } from 'next/navigation';

import { z } from 'zod';

import { dismissIntroductionProposal } from '@/actions/introductions';
import { CopyOptInMessage } from '@/app/copy-opt-in-message';
import { AddFounderEmail, RecordAnswer } from '@/app/introduction-panels';
import { Clock, Moment } from '@/app/moment';
import { ConfirmButton } from '@/components/confirm-button';
import { ExternalLink } from '@/components/external-link';
import { Group } from '@/components/group';
import { PageHeading } from '@/components/page-heading';
import { agentLinks } from '@/lib/agent-links';
import { getIntroduction } from '@/lib/server/introduction-queries';
import { personHref } from '@/lib/server/people-queries';

type Introduction = NonNullable<Awaited<ReturnType<typeof getIntroduction>>>;
type Party = Introduction['parties'][number];

const answers = {
  waiting: 'Awaiting decision',
  agreed: 'Agreed',
  declined: 'Declined',
  revoked: 'Revoked',
};
const tones = { waiting: 'quiet', agreed: 'ok', declined: 'problem', revoked: 'problem' } as const;

function PartyAnswer({
  introduction,
  party,
  other,
}: {
  introduction: Introduction;
  party: Party;
  other: string;
}) {
  const dismissed = Boolean(introduction.dismissedAt);
  const canRecord =
    !dismissed &&
    (party.decision === 'agreed' ||
      (party.decision === 'waiting' && introduction.identitiesCurrent));
  return (
    <Group
      title={party.name}
      status={
        <span className="state-label" data-tone={tones[party.decision]}>
          {dismissed && party.decision === 'waiting'
            ? 'No decision recorded'
            : answers[party.decision]}
        </span>
      }
      action={
        canRecord && (
          <RecordAnswer
            key={party.decision}
            introductionId={introduction.id}
            personId={party.personId}
            name={party.name}
            agreed={party.decision === 'agreed'}
            canAgree={introduction.canAgree}
            disclosureDigest={introduction.disclosureDigest}
          />
        )
      }
    >
      <div className="introduction-text">
        <p className="muted">Would share with {other}</p>
        <p>
          {party.name}, {party.blurb}
        </p>
        {party.evidence && party.updatedAt && (
          <p>
            <span className="muted">
              Recorded <Moment at={party.updatedAt.toISOString()} as="sentence" />:
            </span>{' '}
            {party.evidence}
          </p>
        )}
        <Link className="person-source-link" href={personHref(party.personId)}>
          View {party.name}
        </Link>
      </div>
    </Group>
  );
}

function AskFounder({ introduction }: { introduction: Introduction }) {
  if (!introduction.privateOptInMessage || !introduction.canLinkFounderEmail) return null;
  const [founder] = introduction.parties;
  return (
    <Group
      title={`Ask ${founder.name} in private`}
      description="A reply only shows interest. Record a yes once both can see the exact email."
      action={
        <AddFounderEmail
          introductionId={introduction.id}
          personId={founder.personId}
          name={founder.name}
          agentName={introduction.agentName}
        />
      }
    >
      <div className="introduction-text">
        <CopyOptInMessage message={introduction.privateOptInMessage} />
      </div>
    </Group>
  );
}

/** The exact email both would get, or the draft from before there was one. */
function Email({ introduction }: { introduction: Introduction }) {
  const { emailPreview, draft, delivery, reviewStatus } = introduction;
  if (!emailPreview && !draft) return null;
  return (
    <Group
      title={draft ? 'Introduction draft' : 'The email'}
      action={
        draft && (
          <Link className="person-source-link" href={`/approvals?agent=${introduction.agentId}`}>
            View in Approvals
          </Link>
        )
      }
    >
      <div className="introduction-text">
        {emailPreview && (
          <>
            <p>To {emailPreview.to.join(', ')}</p>
            <p>Subject {emailPreview.subject}</p>
          </>
        )}
        <blockquote className="approvals-preview">{emailPreview?.draft ?? draft}</blockquote>
        {emailPreview && <p className="muted">Both participants will see both email addresses.</p>}
        {reviewStatus === 'approved' && <p className="muted">You approved this draft.</p>}
        {delivery && (
          <p className="muted">
            Delivery: {delivery.status}
            {delivery.reason && `. ${delivery.reason}`}
          </p>
        )}
        {delivery?.providerMessageId && (
          <details>
            <summary>Details</summary>
            <p>Message ID {delivery.providerMessageId}</p>
          </details>
        )}
      </div>
    </Group>
  );
}

export default async function IntroductionPage({ params }: { params: Promise<{ id: string }> }) {
  const parsed = z.uuid().safeParse((await params).id);
  if (!parsed.success) notFound();
  const introduction = await getIntroduction(parsed.data);
  if (!introduction) notFound();
  const [first, second] = introduction.parties;
  const blocked = Boolean(introduction.blockedReason) && !introduction.canLinkFounderEmail;
  const now = new Date().toISOString();
  return (
    <Clock now={now}>
      <main className="workspace-main people-workspace person-record" id="main" tabIndex={-1}>
        <PageHeading
          title={`${first.name} and ${second.name}`}
          trail={[{ href: '/people/introductions', label: 'Introductions' }]}
          description={introduction.blockedReason}
          action={
            <span className="state-label" data-tone={blocked ? 'problem' : 'attention'}>
              {introduction.status}
            </span>
          }
        />
        <Group title="Why this match">
          <div className="introduction-text">
            <p>{introduction.rationale}</p>
            <p className="muted">
              Suggested by {introduction.agentName}
              {'. '}
              <Link
                className="person-source-link"
                href={
                  introduction.runId
                    ? agentLinks.run(introduction.agentId, introduction.runId)
                    : agentLinks.today(introduction.agentId)
                }
              >
                {introduction.runId ? 'See how it got there' : `Open ${introduction.agentName}`}
              </Link>
            </p>
          </div>
        </Group>
        {introduction.sourcePost && (
          <Group title="Original X post">
            <div className="introduction-text">
              <blockquote className="approvals-preview">{introduction.sourcePost.text}</blockquote>
              {introduction.sourcePost.href && (
                <ExternalLink className="person-source-link" href={introduction.sourcePost.href}>
                  View original X post
                </ExternalLink>
              )}
            </div>
          </Group>
        )}
        <AskFounder introduction={introduction} />
        <Email introduction={introduction} />
        {introduction.legacy && (
          <p className="muted">
            For reading only. Sharing email addresses needs a new suggestion and a new yes from
            both.
          </p>
        )}
        <PartyAnswer introduction={introduction} party={first} other={second.name} />
        <PartyAnswer introduction={introduction} party={second} other={first.name} />
        {introduction.dismissedAt && (
          <p className="muted">
            Dismissed by {introduction.dismissedBy},{' '}
            <Moment at={introduction.dismissedAt.toISOString()} as="sentence" />
          </p>
        )}
        {introduction.canDismiss && (
          <div>
            <ConfirmButton
              variant="outline"
              title="Dismiss this proposal?"
              description="Nobody can agree to it or approve it any more, and nothing waiting is sent. It stays in the list."
              confirmLabel="Dismiss proposal"
              pendingLabel="Dismissing…"
              action={dismissIntroductionProposal}
              fields={{ introductionId: introduction.id }}
            >
              Dismiss proposal
            </ConfirmButton>
          </div>
        )}
      </main>
    </Clock>
  );
}
