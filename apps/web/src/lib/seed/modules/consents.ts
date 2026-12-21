import { doNotContact, recipientConsents } from '@/lib/schema';
import { demoConsents } from '@/lib/seed/catalog';
import { demoTime } from '@/lib/seed/clock';
import { DEMO_ACTOR, DEMO_AGENTS } from '@/lib/seed/ids';
import type { SeedModule } from '@/lib/seed/types';

export const consentsModule: SeedModule = {
  name: 'consents',
  async apply({ tx, now }) {
    for (const row of demoConsents()) {
      await tx
        .insert(recipientConsents)
        .values({
          agentId: row.agentId,
          recipient: row.recipient,
          scope: row.scope,
          evidence: row.evidence,
          granted: row.granted,
          updatedAt: demoTime(now, row.updatedOffsetMs),
          actor: DEMO_ACTOR,
        })
        .onConflictDoUpdate({
          target: [
            recipientConsents.agentId,
            recipientConsents.recipient,
            recipientConsents.scope,
            recipientConsents.introductionId,
          ],
          set: {
            evidence: row.evidence,
            granted: row.granted,
            updatedAt: demoTime(now, row.updatedOffsetMs),
            actor: DEMO_ACTOR,
          },
        });
    }
    await tx
      .insert(doNotContact)
      .values([
        {
          recipient: 'jordan@example.com',
          source: 'opt-out',
          evidence: 'Please take me off your list, thanks.',
          actor: DEMO_ACTOR,
          agentId: DEMO_AGENTS.sarah,
          createdAt: demoTime(now, -26 * 60 * 60 * 1000),
        },
        {
          recipient: 'reddit:@demo_opted_out',
          source: 'admin',
          evidence: 'Asked in a support call not to be contacted.',
          actor: DEMO_ACTOR,
          createdAt: demoTime(now, -90 * 60 * 60 * 1000),
        },
      ])
      .onConflictDoNothing();
  },
};
