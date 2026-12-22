import { emailMailboxes, emailMessages, emailThreads } from '@/lib/schema';
import { DEMO_ACTOR, DEMO_AGENTS, DEMO_CONFIGS, DEMO_EMAIL } from '@/lib/seed/ids';
import type { SeedModule } from '@/lib/seed/types';

export const emailModule: SeedModule = {
  name: 'email',
  async apply({ tx, now }) {
    const agentId = DEMO_AGENTS.sarah;
    const configurationId = DEMO_CONFIGS.sarahV2;

    await tx
      .insert(emailMailboxes)
      .values({
        agentId,
        address: 'sarah@inbound.example.test',
        enabled: true,
      })
      .onConflictDoUpdate({
        target: emailMailboxes.agentId,
        set: { address: 'sarah@inbound.example.test', enabled: true },
      });

    await tx
      .insert(emailThreads)
      .values({ id: DEMO_EMAIL.threadId, agentId })
      .onConflictDoNothing();
    await tx
      .insert(emailMessages)
      .values({
        id: DEMO_EMAIL.messageId,
        agentId,
        threadId: DEMO_EMAIL.threadId,
        configurationId,
        resendEmailId: DEMO_EMAIL.messageId,
        event: { fixture: DEMO_ACTOR },
        sender: 'customer@example.test',
        subject: 'Invoice history',
        receivedAt: now,
        body: 'Where can I find my invoices?',
        messageId: 'invoice-history@example.test',
      })
      .onConflictDoNothing();
  },
};
