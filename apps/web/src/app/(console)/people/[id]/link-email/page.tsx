import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';

import { z } from 'zod';

import { linkFounderEmail } from '@/actions/people';
import { WorkspaceField } from '@/app/workspace-field';
import { WorkspaceForm } from '@/app/workspace-form';
import { FieldGroup } from '@/components/ui/field';
import { getIntroduction } from '@/lib/server/introduction-queries';

export default async function LinkFounderEmailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ introduction?: string }>;
}) {
  const [{ id }, search] = await Promise.all([params, searchParams]);
  const input = z
    .object({ id: z.uuid(), introduction: z.uuid() })
    .safeParse({ id, introduction: search.introduction });
  if (!input.success) notFound();
  const introduction = await getIntroduction(input.data.introduction);
  if (!introduction || introduction.parties[0].personId !== id) notFound();
  const back = `/people/introductions/${introduction.id}`;
  if (!introduction.canLinkFounderEmail) redirect(back);

  return (
    <main className="workspace-main people-workspace space-y-4" id="main" tabIndex={-1}>
      <nav className="agent-breadcrumb" aria-label="Breadcrumb">
        <Link href={back}>Back to introduction</Link>
      </nav>
      <h1>Link email for {introduction.parties[0].name}</h1>
      <WorkspaceForm action={linkFounderEmail} label="Link email and return">
        <input type="hidden" name="introductionId" value={introduction.id} />
        <input type="hidden" name="personId" value={id} />
        <FieldGroup>
          <WorkspaceField
            id="founder-email"
            name="address"
            label="Founder email address"
            description={`Use the address that sent an email to ${introduction.agentName}.`}
            type="email"
            required
            maxLength={320}
          />
          <WorkspaceField
            id="link-email-reason"
            name="reason"
            label="Reason for linking"
            required
            maxLength={1000}
          />
        </FieldGroup>
      </WorkspaceForm>
    </main>
  );
}
