import { randomUUID } from 'node:crypto';

import type { Sql } from 'postgres';

import { db } from '@/lib/db';
import { runSession } from '@/lib/runtime/sessions/engine';
import { createSession, ensureMission, postEvent } from '@/lib/runtime/sessions/store';
import type { Session } from '@/lib/runtime/sessions/types';

export type Call = [tool: string, input: unknown];
/** A function runs once the engine has offered its tools and asks the model for the step. */
type Step = Call[] | ((requests: ModelRequest[]) => Promise<Call[]>);

/** What the engine offered and sent to the model, per request. */
interface ModelRequest {
  messages: unknown[];
  tools?: { function: { name: string; description: string; parameters: unknown } }[];
}

/** Answers as OpenRouter would: one step for each list of calls, then a closing text. */
function scriptedModel(steps: Step[]) {
  const requests: ModelRequest[] = [];
  const replies: Step[] = [...steps, []];
  const answer = async (init?: RequestInit) => {
    requests.push(JSON.parse(init?.body as string) as ModelRequest);
    const step = replies.shift();
    const calls = typeof step === 'function' ? await step(requests) : step;
    if (!calls) throw new Error('The engine called the model more often than expected.');
    return Response.json({
      id: 'fixture',
      model: 'fixture',
      choices: [
        {
          index: 0,
          finish_reason: calls.length ? 'tool_calls' : 'stop',
          message: {
            role: 'assistant',
            content: calls.length ? '' : 'Done.',
            tool_calls: calls.map(([name, input], index) => ({
              id: `call_${index}`,
              type: 'function',
              function: { name, arguments: JSON.stringify(input) },
            })),
          },
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: 0.001 },
    });
  };
  const endpoints = (id: string) =>
    Response.json({
      data: {
        id,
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
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const quoted = /models\/(.+)\/endpoints$/.exec(url);
    return quoted ? endpoints(quoted[1]) : await answer(init);
  }) as typeof fetch;
  return { requests, fetchImpl };
}

export async function mission(agentId: string) {
  const id = await db().transaction((tx) => ensureMission(tx, agentId));
  if (!id) throw new Error('The agent has no configuration.');
  return id;
}

export async function openSession(
  agent: { id: string; configurationId: string },
  options: Partial<Pick<Session, 'kind' | 'simulated' | 'memorySnapshot' | 'parentId'>> = {},
) {
  return await db().transaction((tx) =>
    createSession(tx, {
      agentId: agent.id,
      configurationId: agent.configurationId,
      kind: 'playground',
      simulated: true,
      objective: 'Fixture',
      parentCall: options.parentId && randomUUID(),
      actor: 'fixture',
      ...options,
    }),
  );
}

/** The mission as a worker holds it, for a test that asks the policy gateway directly. */
export async function heldMission(sql: Sql, agentId: string) {
  const sessionId = await mission(agentId);
  const executionToken = randomUUID();
  await sql`update agent_sessions set status = 'awake', execution_token = ${executionToken}
    where id = ${sessionId}`;
  return { sessionId, executionToken };
}

/** Wake the session, let the model make these calls through the real engine, and read the results. */
export async function act(sql: Sql, sessionId: string, ...steps: Step[]) {
  const read = async () =>
    (
      await sql<{ from: number; jobId: string }[]>`
        select next_seq as "from", job_id as "jobId" from agent_sessions where id = ${sessionId}`
    )[0];
  const { from } = await read();
  await db().transaction((tx) =>
    postEvent(tx, sessionId, {
      key: randomUUID(),
      source: 'administrator',
      type: 'message',
      body: 'Carry on.',
    }),
  );
  const { jobId } = await read();
  const model = scriptedModel(steps);
  await runSession({ id: jobId, payload: { sessionId } }, new AbortController().signal, {
    fetchImpl: model.fetchImpl,
  });
  await sql`update jobs set status = 'completed' where id = ${jobId}`;
  const calls = await sql<{ output: { result: Record<string, unknown> } }[]>`
    select output from session_tool_calls where session_id = ${sessionId} and seq >= ${from}
    order by seq, position`;
  return {
    results: calls.map(({ output }) => output.result),
    requests: model.requests,
    tools: (model.requests[0]?.tools ?? []).map((tool) => tool.function.name),
  };
}

export async function inbox(sql: Sql, sessionId: string, type?: string) {
  const rows = await sql<{ key: string; source: string; type: string; body: string }[]>`
    select key, source, type, body from session_inbox where session_id = ${sessionId}
    ${type ? sql`and type = ${type}` : sql``} order by created_at, id`;
  return [...rows];
}
