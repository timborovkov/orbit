import 'server-only';

import { asc, eq, sql } from 'drizzle-orm';

import { requireAdmin } from '@/lib/auth';
import { db } from '@/lib/db';
import { agents, agentSkills, skills } from '@/lib/schema';

/** The agents joined to a row, by name. */
export const usingAgents = sql<{ id: string; name: string }[]>`coalesce(
  json_agg(json_build_object('id', ${agents.id}, 'name', ${agents.name}) ORDER BY ${agents.name})
    FILTER (WHERE ${agents.id} IS NOT NULL), '[]')`;

export async function listSkills() {
  const email = await requireAdmin();
  const rows = await db()
    .select({
      id: skills.id,
      name: skills.name,
      title: skills.title,
      description: skills.description,
      body: skills.body,
      version: skills.version,
      actor: skills.actor,
      createdAt: skills.createdAt,
      updatedAt: skills.updatedAt,
      agents: usingAgents,
    })
    .from(skills)
    .leftJoin(agentSkills, eq(agentSkills.skillId, skills.id))
    .leftJoin(agents, eq(agents.id, agentSkills.agentId))
    .groupBy(
      skills.id,
      skills.name,
      skills.title,
      skills.description,
      skills.body,
      skills.version,
      skills.actor,
      skills.createdAt,
      skills.updatedAt,
    )
    .orderBy(asc(skills.name));

  return {
    email,
    items: rows.map((row) => ({
      ...row,
      agentCount: row.agents.length,
    })),
  };
}

/** Catalogue fields for Access pickers — never includes Markdown bodies. */
export async function listSkillSummaries() {
  const email = await requireAdmin();
  const rows = await db()
    .select({
      id: skills.id,
      name: skills.name,
      title: skills.title,
      description: skills.description,
      version: skills.version,
    })
    .from(skills)
    .orderBy(asc(skills.name));

  return { email, items: rows };
}

/** The skills an agent may load, in no particular order. */
export async function listAgentSkillIds(agentId: string) {
  await requireAdmin();
  const rows = await db()
    .select({ skillId: agentSkills.skillId })
    .from(agentSkills)
    .where(eq(agentSkills.agentId, agentId));
  return rows.map((row) => row.skillId);
}
