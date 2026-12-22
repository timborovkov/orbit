import { BrowserActivity } from '@/app/browser-activity';

export default async function AgentBrowserPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <BrowserActivity agentId={id} />;
}
