import { ActivityLog } from '@/app/activity-log';

export default async function AgentConversationActivityPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ before?: string }>;
}) {
  const [{ id }, { before }] = await Promise.all([params, searchParams]);
  return <ActivityLog agentId={id} before={before} conversations />;
}
