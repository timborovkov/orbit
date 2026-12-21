import { ExternalLink } from '@/components/external-link';
export function FollowingProposal({
  account,
  evidence,
  recipients,
}: {
  account?: string | null;
  evidence?: string | null;
  recipients: string[];
}) {
  if (!account) return null;
  const id = recipients[0]?.match(/^x:(\d+)$/)?.[1];
  return (
    <p>
      {id ? (
        <ExternalLink href={'https://x.com/i/user/' + id}>@{account}</ExternalLink>
      ) : (
        '@' + account
      )}
      {evidence && (
        <>
          {' '}
          ·{' '}
          {/^https:\/\/x\.com\/i\/status\/\d+$/.test(evidence) ? (
            <ExternalLink href={evidence}>Supporting post</ExternalLink>
          ) : (
            evidence
          )}
        </>
      )}
    </p>
  );
}
