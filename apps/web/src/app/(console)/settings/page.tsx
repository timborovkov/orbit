import { PageHeading } from '@/components/page-heading';
import { SettingRow } from '@/components/setting-row';
import { counted } from '@/lib/library-display';
import { listApiTokens } from '@/lib/server/api-tokens';
import { countDoNotContact } from '@/lib/server/do-not-contact';
import { listOAuthGrants } from '@/lib/server/oauth/grants';

export const dynamic = 'force-dynamic';

export default async function SettingsPage() {
  const [tokens, grants, blocked] = await Promise.all([
    listApiTokens(),
    listOAuthGrants(),
    countDoNotContact(),
  ]);
  const open = {
    tokens: tokens.filter(({ status }) => status === 'active').length,
    apps: grants.filter(({ status }) => status === 'active').length,
  };
  return (
    <main className="workspace-main" id="main" tabIndex={-1}>
      <PageHeading title="Settings" />
      <div className="group-surface">
        <SettingRow
          label="Do not contact"
          value={blocked ? `${counted(blocked, 'contact')} no agent writes to` : 'Nobody yet'}
          href="/settings/do-not-contact"
        />
        <SettingRow label="Agent templates" value="What new agents start with" href="/templates" />
        <SettingRow
          label="Test cases"
          value="Check a change of an agent before it counts"
          href="/evaluations"
        />
        <SettingRow
          label="API access and apps"
          value={
            open.tokens + open.apps
              ? `${counted(open.tokens, 'token')}, ${counted(open.apps, 'connected app')}`
              : 'Nothing else has access'
          }
          href="/settings/access"
        />
        <SettingRow
          label="Recent changes"
          value="Who changed what in this workspace"
          href="/settings/changes"
        />
      </div>
    </main>
  );
}
