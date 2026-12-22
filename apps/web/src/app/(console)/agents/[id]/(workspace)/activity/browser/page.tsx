import { BrowserTab } from '@/app/browser-tab';

export default async function AgentBrowserPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <BrowserTab agentId={id} />;
}
