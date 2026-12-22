import { randomUUID } from 'node:crypto';

import type { Sql } from 'postgres';

import { budgetDefaults } from '@/lib/budgets';
import { claimJobs, completeJob } from '@/lib/queue/jobs';
import type { JobRecord } from '@/lib/queue/types';
import { encryptCredential } from '@/lib/runtime/secrets';
import { SESSION_JOB_TYPE } from '@/lib/runtime/sessions/types';

export type Reply = { text?: string; calls?: [name: string, input: unknown][] };
export type ModelRequest = {
  stream?: boolean;
  messages: { role: string; content: unknown }[];
  tools?: { function: { name: string } }[];
};

/** The text of one request, for a script that answers by what it was asked. */
export const said = (request: ModelRequest) => JSON.stringify(request.messages);

function answer({ text, calls }: Reply) {
  return {
    role: 'assistant',
    content: text ?? '',
    tool_calls: calls?.map(([name, value], index) => ({
      index,
      id: `call_${index}`,
      type: 'function',
      function: { name, arguments: JSON.stringify(value) },
    })),
  };
}
const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: 0.001 };

/**
 * An OpenRouter stand-in. `between` runs after half of a streamed answer was sent and before
 * the rest is, so a test can look at what is visible meanwhile.
 */
export function scriptedModel(
  reply: (request: ModelRequest) => Reply,
  between: () => Promise<void> = () => Promise.resolve(),
) {
  const requests: ModelRequest[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const quoted = /models\/(.+)\/endpoints$/.exec(url);
    if (quoted)
      return Response.json({
        data: {
          id: quoted[1],
          endpoints: [
            {
              tag: 'fixture',
              context_length: 200_000,
              supported_parameters: ['tools', 'tool_choice', 'max_tokens'],
              pricing: { prompt: '0.000003', completion: '0.000015' },
            },
          ],
        },
      });
    const request = JSON.parse(init?.body as string) as ModelRequest;
    requests.push(request);
    const next = reply(request);
    const finish = next.calls ? 'tool_calls' : 'stop';
    if (!request.stream)
      return Response.json({
        id: 'fixture',
        model: 'fixture',
        choices: [{ index: 0, finish_reason: finish, message: answer(next) }],
        usage,
      });
    const text = next.text ?? '';
    const half = Math.ceil(text.length / 2);
    const chunk = (delta: object, reason: string | null = null) =>
      `data: ${JSON.stringify({ id: 'fixture', model: 'fixture', choices: [{ index: 0, delta, finish_reason: reason }] })}\n\n`;
    const encoder = new TextEncoder();
    return new Response(
      new ReadableStream({
        async start(controller) {
          const send = (value: string) => controller.enqueue(encoder.encode(value));
          send(chunk({ role: 'assistant', content: text.slice(0, half) }));
          await between();
          send(chunk({ ...answer(next), content: text.slice(half) }));
          send(chunk({}, finish));
          send(
            `data: ${JSON.stringify({ id: 'fixture', model: 'fixture', choices: [], usage })}\n\n`,
          );
          send('data: [DONE]\n\n');
          controller.close();
        },
      }),
      { headers: { 'content-type': 'text/event-stream' } },
    );
  }) as typeof fetch;
  return { requests, fetchImpl };
}

/** An agent on trial with as many saved versions as asked for, told apart by their mission. */
export async function seedAgent(
  sql: Sql,
  { versions = 1, tools = [] as string[], lifecycle = 'shadow' } = {},
) {
  const id = randomUUID();
  const budgets = { ...budgetDefaults, dailySpendCents: null, monthlySpendCents: null };
  await sql`
    INSERT INTO agents(id, name, mission, lifecycle, budgets, enabled_tools)
    VALUES (${id}, 'Ada', 'Fixture', ${lifecycle}, ${sql.json(budgets)}, ${sql.json(tools)})`;
  const versionIds: string[] = [];
  for (let version = 1; version <= versions; version++) {
    const [row] = await sql`
      INSERT INTO agent_configurations(agent_id, version, config, actor)
      SELECT ${id}, ${version}::int,
        config || jsonb_build_object('name', 'Ada', 'mission', ${`Mission of version ${version}`}::text),
        'test'
      FROM templates WHERE id='support' RETURNING id`;
    versionIds.push(row.id as string);
  }
  await sql`INSERT INTO agent_credentials VALUES (${id}, ${encryptCredential(id, 'fixture')})`;
  return { id, versionIds };
}

const claimed = new Map<string, JobRecord>();

/** Do what the worker does until none of this agent's sessions has work due. */
export async function drainSessions(
  sql: Sql,
  agentId: string,
  handle: (job: JobRecord) => Promise<unknown>,
) {
  for (let turns = 0; turns < 40; turns++) {
    for (const job of await claimJobs({
      workerId: 'session-fixtures',
      types: [SESSION_JOB_TYPE],
      leaseMs: 600_000,
      limit: 20,
    }))
      claimed.set(job.id, job);
    const job = [...claimed.values()].find(({ payload }) => payload.agentId === agentId);
    if (!job) return;
    claimed.delete(job.id);
    const [{ status }] = await sql`SELECT status FROM jobs WHERE id=${job.id}`;
    if (status !== 'claimed') continue;
    await handle(job);
    await completeJob(job.id, 'session-fixtures');
  }
  throw new Error('The sessions did not come to rest.');
}
