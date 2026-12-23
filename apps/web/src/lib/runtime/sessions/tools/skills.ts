import { and, asc, eq } from 'drizzle-orm';
import { z } from 'zod';

import { db } from '@/lib/db';
import { sessionTool, type ToolSource } from '@/lib/runtime/sessions/types';
import { LOAD_SKILL_TOOL } from '@/lib/runtime/skills';
import { agentSkills, skills } from '@/lib/schema';

/** Below the engine's limit on one result, with room for the other fields. */
const PART_CHARS = 16_000;

/** Skills an administrator wrote and attached. Only names and summaries sit in the context. */
export const skillsTools: ToolSource = async ({ agent }) => {
  const attached = await db()
    .select({ name: skills.name, description: skills.description })
    .from(agentSkills)
    .innerJoin(skills, eq(skills.id, agentSkills.skillId))
    .where(eq(agentSkills.agentId, agent.id))
    .orderBy(asc(skills.name));
  if (!attached.length) return [];
  const catalogue = attached.map(({ name, description }) => `- ${name}: ${description}`);
  return [
    sessionTool({
      name: LOAD_SKILL_TOOL,
      description: `Load the full instructions of a skill when its description fits your work. Your skills:\n${catalogue.join('\n')}`,
      effect: 'read',
      input: z.object({
        name: z.string().trim().min(1).max(80),
        part: z.int().min(1).default(1).describe('Long skills come in parts.'),
      }),
      action: ({ name }) => ({ type: LOAD_SKILL_TOOL, payload: { name } }),
      execute: async ({ name, part }, { session }) => {
        const [skill] = await db()
          .select({ title: skills.title, version: skills.version, body: skills.body })
          .from(agentSkills)
          .innerJoin(skills, eq(skills.id, agentSkills.skillId))
          .where(and(eq(agentSkills.agentId, session.agentId), eq(skills.name, name)));
        const parts = Math.ceil((skill?.body.length ?? 0) / PART_CHARS);
        if (part > parts) return { result: { error: 'There is no such skill or part.' } };
        return {
          result: {
            ...skill,
            name,
            part,
            parts,
            body: skill.body.slice((part - 1) * PART_CHARS, part * PART_CHARS),
          },
        };
      },
    }),
  ];
};
