import { adminChatModule } from '@/lib/seed/modules/admin-chat';
import { agentsModule } from '@/lib/seed/modules/agents';
import { approvalsModule } from '@/lib/seed/modules/approvals';
import { auditModule } from '@/lib/seed/modules/audit';
import { browserModule } from '@/lib/seed/modules/browser';
import { configurationsModule } from '@/lib/seed/modules/configurations';
import { consentsModule } from '@/lib/seed/modules/consents';
import { controlsModule } from '@/lib/seed/modules/controls';
import { credentialsModule } from '@/lib/seed/modules/credentials';
import { discoveryModule } from '@/lib/seed/modules/discovery';
import { emailModule } from '@/lib/seed/modules/email';
import { evaluationsModule } from '@/lib/seed/modules/evaluations';
import { followUpsModule } from '@/lib/seed/modules/follow-ups';
import { introductionRecipientsModule } from '@/lib/seed/modules/introduction-recipients';
import { introductionsModule } from '@/lib/seed/modules/introductions';
import { knowledgeModule } from '@/lib/seed/modules/knowledge';
import { knowledgeLibrariesModule } from '@/lib/seed/modules/knowledge-libraries';
import { memoryModule } from '@/lib/seed/modules/memory';
import { peopleModule } from '@/lib/seed/modules/people';
import { researchModule } from '@/lib/seed/modules/research';
import { routinesModule } from '@/lib/seed/modules/routines';
import { runsModule } from '@/lib/seed/modules/runs';
import { tregModule } from '@/lib/seed/modules/treg';
import { usageModule } from '@/lib/seed/modules/usage';
import { versionTagsModule } from '@/lib/seed/modules/version-tags';
import { xAccountsModule } from '@/lib/seed/modules/x-accounts';
import { xReplyReviewsModule } from '@/lib/seed/modules/x-reply-reviews';
import type { SeedModule } from '@/lib/seed/types';

/**
 * Ordered seed modules. Add a new feature area by exporting a SeedModule and
 * appending it here — typically a few lines once the catalog rows exist.
 */
export const seedModules: SeedModule[] = [
  controlsModule,
  agentsModule,
  configurationsModule,
  versionTagsModule,
  credentialsModule,
  usageModule,
  runsModule,
  adminChatModule,
  researchModule,
  tregModule,
  consentsModule,
  approvalsModule,
  knowledgeModule,
  knowledgeLibrariesModule,
  emailModule,
  memoryModule,
  discoveryModule,
  xReplyReviewsModule,
  xAccountsModule,
  routinesModule,
  peopleModule,
  introductionsModule,
  introductionRecipientsModule,
  followUpsModule,
  browserModule,
  evaluationsModule,
  auditModule,
];

export function listSeedModuleNames(): string[] {
  return seedModules.map((module) => module.name);
}
