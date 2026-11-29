import 'server-only';

import type { Db, Tx } from '@/lib/db';
import { mcpToolId, normalizeMcpAllowlist } from '@/lib/mcp-allowlist';
import { mcpConnections, skills, tregCatalog } from '@/lib/schema';
import { startingTools } from '@/lib/starting-tools';

export async function startingToolLibrary(store: Tx | Db) {
  const [skillRows, connections, operations] = await Promise.all([
    store.select({ id: skills.id, name: skills.name, title: skills.title }).from(skills),
    store
      .select({
        id: mcpConnections.id,
        name: mcpConnections.name,
        allow: mcpConnections.toolAllowlist,
      })
      .from(mcpConnections),
    store.select().from(tregCatalog),
  ]);
  const options = { ...startingTools };
  for (const s of skillRows) options['skill:' + s.name] = 'Skill · ' + s.title;
  const remote = connections.flatMap((c) =>
    (normalizeMcpAllowlist(c.allow) ?? [])
      .filter((t) => t.readOnly)
      .map((t) => ({ id: mcpToolId(c.name, t.name), connectionId: c.id, tool: t.name })),
  );
  for (const r of remote) options[r.id] = r.id;
  for (const op of operations) if (!op.contract.privateBinding) options[op.id] = op.contract.title;
  return { options, skills: skillRows, remote };
}
