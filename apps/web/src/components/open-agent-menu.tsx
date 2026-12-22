import Link from 'next/link';

import { Bot, ChevronDown } from 'lucide-react';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { agentLinks } from '@/lib/agent-links';

export interface AgentOption {
  id: string;
  name: string;
}

const places = {
  skills: (id: string) => agentLinks.brief(id, 'skills'),
  mcp: (id: string) => agentLinks.abilities(id, 'tools'),
};

export function OpenAgentMenu({
  agents,
  section,
}: {
  agents: AgentOption[];
  section: 'skills' | 'mcp';
}) {
  if (!agents.length) return null;
  return (
    <div className="library-attach">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="outline" size="sm">
            <Bot size={16} aria-hidden="true" />
            Manage agent access
            <ChevronDown size={14} aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="library-menu">
          {agents.map((agent) => (
            <DropdownMenuItem key={agent.id} asChild>
              <Link href={places[section](agent.id)}>{agent.name}</Link>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
