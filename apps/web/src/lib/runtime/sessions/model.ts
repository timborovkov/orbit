import { createOpenRouter } from '@openrouter/ai-sdk-provider';
import {
  APICallError,
  type AssistantModelMessage,
  generateText,
  type ModelMessage,
  streamText,
  tool,
  type ToolSet,
} from 'ai';
import { and, eq, inArray, or } from 'drizzle-orm';
import { z } from 'zod';

import { hasSpendCap, parseBudgets } from '@/lib/budgets';
import { db } from '@/lib/db';
import { reserveRequestQuota } from '@/lib/policy/gateway';
import { ProviderInferenceError } from '@/lib/runtime/errors';
import type { ResolvedModelProfile } from '@/lib/runtime/model-profiles';
import {
  costMicrosFromSteps,
  openRouterContextLength,
  quoteOpenRouter,
  reasoningParameter,
  refusedUnbilled,
} from '@/lib/runtime/openrouter';
import { resolveOpenRouterApiKey } from '@/lib/runtime/openrouter-key';
import { upstreamProvider } from '@/lib/runtime/openrouter-routing';
import { inputTokenBound } from '@/lib/runtime/sessions/context';
import type { RequestedCall } from '@/lib/runtime/sessions/store';
import type { Session, SessionTool } from '@/lib/runtime/sessions/types';
import { traceModelCall } from '@/lib/runtime/telemetry';
import {
  agents,
  agentSessions,
  credentials,
  evaluationCases,
  evaluationComparisons,
  sessionToolCalls,
} from '@/lib/schema';

const CALL_TIMEOUT_MS = 180_000;
const MAX_PROVIDERS = 3;
const PREVIEW_EVERY_MS = 250;

export interface ModelStep {
  /** Undefined when the model returned nothing at all. */
  message: ModelMessage | undefined;
  calls: RequestedCall[];
  text: string;
  costMicros: number;
}

/** Reads that return what people wrote to the agent in private, or what it learned from that. */
const PRIVATE_READS = [
  'list_email_threads',
  'read_email_thread',
  'x_read_dms',
  'search_conversations',
  'search_memory',
  'search_people',
  'check_introductions',
  'browser_task',
  'list_schedules',
];

/** Whether an evaluation replays a message that somebody sent the agent in private. */
async function replaysPrivateMessage(sessionId: string) {
  const [row] = await db()
    .select({ kind: evaluationCases.sourceKind, channel: evaluationCases.sourceChannel })
    .from(evaluationComparisons)
    .innerJoin(evaluationCases, eq(evaluationCases.id, evaluationComparisons.caseId))
    .where(
      or(
        eq(evaluationComparisons.leftSessionId, sessionId),
        eq(evaluationComparisons.rightSessionId, sessionId),
      ),
    );
  // Posts on X are public. A session without its case may hold anything.
  return !row || (row.kind !== 'playground' && row.channel !== 'x');
}

/** Whether a session, or a task it delegated, has looked at private messages. */
async function readPrivateMessages(sessionId: string) {
  const [call] = await db()
    .select({ tool: sessionToolCalls.tool })
    .from(sessionToolCalls)
    .innerJoin(agentSessions, eq(agentSessions.id, sessionToolCalls.sessionId))
    .where(
      and(
        or(eq(agentSessions.id, sessionId), eq(agentSessions.parentId, sessionId)),
        inArray(sessionToolCalls.tool, PRIVATE_READS),
      ),
    )
    .limit(1);
  return Boolean(call);
}

/**
 * One paid model call: priced, reserved against the agent's budget, sent and settled on its own.
 * The reservation also checks that this worker still holds the session and that the agent is
 * neither paused nor stopped, so either takes effect before the next call.
 */
export async function callSessionModel(options: {
  session: Pick<Session, 'id' | 'agentId' | 'kind' | 'configurationId'>;
  token: string;
  profile: ResolvedModelProfile;
  system: string;
  messages: ModelMessage[];
  tools: readonly SessionTool[];
  signal: AbortSignal;
  /** Told the model's context size once it is known. Returning true abandons this call. */
  onContextLength?: (tokens: number | undefined) => boolean;
  /** Told the text so far while the model writes. The answer is streamed only when this is set. */
  onPreview?: (text: string) => Promise<void>;
  fetchImpl?: typeof fetch;
}): Promise<ModelStep | undefined> {
  const { session, profile, system, messages } = options;
  const { agentId } = session;
  const [agent] = await db()
    .select({ budgets: agents.budgets, encryptedKey: credentials.encryptedKey })
    .from(agents)
    .leftJoin(credentials, eq(credentials.agentId, agents.id))
    .where(eq(agents.id, agentId));
  const { apiKey } = resolveOpenRouterApiKey(agentId, agent.encryptedKey);
  const provider = createOpenRouter({ apiKey, fetch: options.fetchImpl });
  // No `execute`: the engine records and authorises every call before it runs one.
  const tools: ToolSet = Object.fromEntries(
    options.tools.map(({ name, description, input }) => [
      name,
      tool({ description, inputSchema: input }),
    ]),
  );
  const hasTools = options.tools.length > 0;
  const reasoning = reasoningParameter(profile);
  const maxInputTokens = inputTokenBound([
    system,
    messages,
    options.tools.map(({ name, description, input }) => [
      name,
      description,
      z.toJSONSchema(input, { io: 'input' }),
    ]),
  ]);
  const imageCount = messages.reduce(
    (count, { content }) =>
      count +
      (typeof content === 'string' ? 0 : content.filter(({ type }) => type === 'file').length),
    0,
  );
  const quoted = { requireTools: hasTools, maxInputTokens, imageCount };
  const privateContent =
    (session.kind === 'evaluation' && (await replaysPrivateMessage(session.id))) ||
    (await readPrivateMessages(session.id));
  const rejected = new Set<string>();
  for (;;) {
    const capped = hasSpendCap(parseBudgets(agent.budgets));
    const quote = capped
      ? await quoteOpenRouter(
          profile,
          options.signal,
          { ...quoted, throttledProviders: [...rejected] },
          options.fetchImpl,
        )
      : undefined;
    if (options.onContextLength) {
      const contextLength = capped
        ? quote?.contextLength
        : await openRouterContextLength(profile, options.signal, quoted, options.fetchImpl);
      if (options.onContextLength(contextLength)) return;
    }
    const settle = await reserveRequestQuota(agentId, quote?.upperBoundMicros, {
      sessionId: session.id,
      token: options.token,
      signal: options.signal,
    });
    try {
      const request = {
        model: provider(profile.modelId, {
          usage: { include: true },
          extraBody: reasoning ? { reasoning } : undefined,
          provider: quote
            ? {
                only: [quote.endpoint],
                allow_fallbacks: false,
                require_parameters: true,
                max_price: quote.maxPrice,
              }
            : { require_parameters: true },
        }),
        instructions: system,
        messages,
        ...(hasTools && { tools, toolChoice: 'auto' as const }),
        maxOutputTokens: profile.maxOutputTokens,
        temperature: profile.temperature,
        topP: profile.topP,
        topK: profile.topK,
        frequencyPenalty: profile.frequencyPenalty,
        presencePenalty: profile.presencePenalty,
        maxRetries: 0,
        abortSignal: AbortSignal.any([options.signal, AbortSignal.timeout(CALL_TIMEOUT_MS)]),
      };
      const { onPreview } = options;
      const { response, costMicros: billed } = await traceModelCall(
        { ...session, privateContent },
        profile.modelId,
        async (telemetry) => {
          const response = onPreview
            ? await streamReply({ ...request, telemetry }, onPreview)
            : await generateText({ ...request, telemetry });
          return {
            response,
            costMicros: costMicrosFromSteps(response.steps),
            inputTokens: response.usage.inputTokens,
            outputTokens: response.usage.outputTokens,
          };
        },
      );
      // Without a billed cost the full reservation stands.
      if (billed !== undefined) await settle(billed);
      return {
        ...readResponse(response.responseMessages),
        text: response.text.trim(),
        costMicros: billed ?? Number(settle.reservedMicros),
      };
    } catch (error) {
      if (!APICallError.isInstance(error)) {
        if (error instanceof Error && error.name === 'TimeoutError')
          throw new ProviderInferenceError('The model did not answer in time.');
        throw error;
      }
      const status = error.statusCode;
      const refused = refusedUnbilled(error);
      if (refused) await settle(0, 0);
      const upstream = quote && upstreamProvider(quote.endpoint);
      if (refused && upstream && !rejected.has(upstream) && rejected.size < MAX_PROVIDERS) {
        rejected.add(upstream);
        continue;
      }
      throw new ProviderInferenceError(
        `OpenRouter request failed${status ? ` (HTTP ${status})` : ''}.`,
      );
    }
  }
}

async function streamReply(
  request: Parameters<typeof streamText>[0],
  onPreview: (text: string) => Promise<void>,
) {
  let failure: unknown;
  const stream = streamText({
    ...request,
    onError: ({ error }) => {
      failure ??= error;
    },
  });
  let text = '';
  let previewAt = 0;
  for await (const delta of stream.textStream) {
    text += delta;
    if (Date.now() < previewAt) continue;
    previewAt = Date.now() + PREVIEW_EVERY_MS;
    await onPreview(text);
  }
  if (failure) {
    if (APICallError.isInstance(failure)) throw failure;
    request.abortSignal?.throwIfAborted();
    throw new ProviderInferenceError('The model stopped before it finished answering.');
  }
  request.abortSignal?.throwIfAborted();
  return {
    steps: await stream.steps,
    text: await stream.text,
    usage: await stream.usage,
    responseMessages: await stream.responseMessages,
  };
}

/** Keep the assistant's own message. The engine answers its calls, including malformed ones. */
function readResponse(responseMessages: readonly ModelMessage[]) {
  const calls: RequestedCall[] = [];
  const content: Exclude<AssistantModelMessage['content'], string> = [];
  // Reasoning alone is not a turn: some providers reject a message without text or calls.
  let meaningful = false;
  for (const message of responseMessages) {
    if (message.role !== 'assistant') continue;
    const parts =
      typeof message.content === 'string'
        ? [{ type: 'text' as const, text: message.content }]
        : message.content;
    for (const part of parts) {
      if (part.type === 'text') {
        if (!part.text.trim()) continue;
        meaningful = true;
        content.push(part);
      } else if (part.type === 'tool-call') {
        meaningful = true;
        const input: unknown = part.input;
        calls.push({ callId: part.toolCallId, tool: part.toolName, input });
        // Providers accept only an object here, and a malformed call can hold anything.
        const valid = input && typeof input === 'object' && !Array.isArray(input);
        content.push(valid ? part : { ...part, input: {} });
      } else content.push(part);
    }
  }
  return { calls, message: meaningful ? { role: 'assistant' as const, content } : undefined };
}
