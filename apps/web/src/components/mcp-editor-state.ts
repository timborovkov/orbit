import type { McpDiscoveredTool } from '@/actions/mcp';
import type { McpAllowedTool } from '@/lib/mcp-allowlist';

export interface HeaderRow {
  id: string;
  key: string;
  value: string;
}

export interface McpEditorState {
  connectionId?: string;
  name: string;
  url: string;
  transport: 'http' | 'sse';
  tools: McpAllowedTool[];
  headers: HeaderRow[];
  clearHeaders: boolean;
  hasHeaders: boolean;
  /** The server's current tools, once fetched. */
  discovered: McpDiscoveredTool[];
  discoverError?: string;
  error?: string;
}

export function newHeaderRow(): HeaderRow {
  return { id: crypto.randomUUID(), key: '', value: '' };
}

export function emptyMcpEditor(): McpEditorState {
  return {
    name: '',
    url: '',
    transport: 'http',
    tools: [],
    headers: [newHeaderRow()],
    clearHeaders: false,
    hasHeaders: false,
    discovered: [],
  };
}
