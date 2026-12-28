import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';

import { db, type Tx } from '@/lib/db';
import {
  type AuthorizedRun,
  inEvaluation,
  sessionTool,
  type ToolOutcome,
  type ToolSource,
} from '@/lib/runtime/sessions/types';
import { agentTregKey, hashContract } from '@/lib/runtime/treg/catalog';
import { callTreg, tregInputs } from '@/lib/runtime/treg/client';
import { TregLimitError } from '@/lib/runtime/treg/free-calls';
import {
  callOperation,
  operationInput,
  operationInputError,
} from '@/lib/runtime/treg/operation-call';
import { saveTregResult } from '@/lib/runtime/treg/results';
import { settleTreg, tregAllowance } from '@/lib/runtime/treg/usage';
import { actionIntents, tregCatalog, tregUsage } from '@/lib/schema';
import {
  isCatalogCapability,
  isTregOperation,
  type TregOperation,
  tregOperations,
} from '@/lib/treg';

/** Reserved for one call when the agent has no Treg limit, until the real charge is known. */
const UNLIMITED_RESERVE_MICRO = 1_000_000;

async function keyOf(tx: Tx, agentId: string) {
  // A key that cannot be decrypted counts as missing.
  return await agentTregKey(tx, agentId).catch(() => undefined);
}

/** What the gateway needs to know about the agent's Treg account. */
async function readiness(tx: Tx, agentId: string, free = false) {
  const allowance = await tregAllowance(tx, agentId);
  return {
    tregCredentialReady: Boolean(await keyOf(tx, agentId)),
    // A reached limit still leaves the free calls.
    tregBudgetBlocked: !free && allowance === 0,
  };
}

/**
 * Reserve, call and settle one lookup. A call repeated after a crash is never paid for
 * twice: it returns what the first attempt saved, or says that the outcome is unknown.
 */
async function lookUp(
  { session, intentId, signal }: AuthorizedRun,
  free: boolean,
  call: (key: string, ceiling: number | null) => Promise<Record<string, unknown>>,
): Promise<ToolOutcome> {
  const { agentId } = session;
  const reserved = await db().transaction(async (tx) => {
    // The first takes the agent's lock, and a transaction runs its queries in this order.
    const [ceiling, [usage]] = await Promise.all([
      tregAllowance(tx, agentId),
      tx.select().from(tregUsage).where(eq(tregUsage.intentId, intentId)),
    ]);
    if (usage) return { usage };
    const key = await keyOf(tx, agentId);
    if (!key || (ceiling === 0 && !free))
      return { error: 'Treg is unavailable or its limit is reached.' };
    await tx
      .insert(tregUsage)
      .values({ intentId, agentId, reservedMicro: ceiling ?? UNLIMITED_RESERVE_MICRO });
    return { key, ceiling };
  });
  if (reserved.error) return { result: { error: reserved.error } };
  if (reserved.usage) {
    const { status, excerpt } = reserved.usage;
    return {
      result:
        status === 'submitted'
          ? { error: 'This lookup was interrupted. It may have been charged.' }
          : { status, actionId: intentId, untrustedResult: excerpt ?? '' },
    };
  }
  try {
    return { result: await call(reserved.key!, reserved.ceiling!) };
  } catch (error) {
    await db()
      .update(tregUsage)
      .set({ status: 'unconfirmed' })
      .where(eq(tregUsage.intentId, intentId));
    signal.throwIfAborted();
    return {
      result: {
        error:
          error instanceof TregLimitError
            ? error.message
            : 'Treg could not complete the lookup. Check the connection, grant and Treg balance.',
      },
    };
  }
}

const named = (agentId: string, operation: TregOperation) =>
  sessionTool<Record<string, unknown>>({
    name: operation.replaceAll('.', '_'),
    description: `${tregOperations[operation]} using Treg. Free up to a daily limit, then each call is paid for.`,
    effect: 'read',
    input: tregInputs[operation],
    action: async () => ({
      type: operation,
      ...(await db().transaction((tx) => readiness(tx, agentId, true))),
    }),
    execute: (input, run) =>
      lookUp(run, true, async (key, ceiling) => {
        const { intentId, signal } = run;
        const found = await callTreg(operation, input, key, intentId, signal, fetch, {
          ceiling,
          onCost: (charge, id) => settleTreg(intentId, charge, id),
        });
        await db()
          .update(tregUsage)
          .set({ status: 'completed', excerpt: found.untrustedResult.slice(0, 2000) })
          .where(eq(tregUsage.intentId, intentId));
        return found;
      }),
  });

/** Granted catalogue operations this agent's key can still call. */
async function available(store: Tx, agentId: string, grants: string[]) {
  const rows = await store
    .select()
    .from(tregCatalog)
    .where(inArray(tregCatalog.id, grants))
    .orderBy(tregCatalog.id);
  if (!rows.some(({ contract }) => contract.privateBinding)) return rows;
  const key = await keyOf(store, agentId);
  return rows.filter(
    ({ contract }) =>
      !contract.privateBinding || (key && hashContract(key) === contract.credentialBinding),
  );
}

const id = z.string().max(100).describe('The exact ID from treg_find.');

function catalogueTools(agentId: string, grants: string[]) {
  const operations = (tx: Tx) => available(tx, agentId, grants);
  const operation = async (tx: Tx, wanted: string, effect: 'lookup' | 'write') => {
    const entry = (await operations(tx)).find((row) => row.id === wanted);
    return entry?.contract.effect === effect ? entry.contract : undefined;
  };
  const unavailable = { error: 'This operation is unavailable here. Find one with treg_find.' };
  const has = (effect: string) => grants.some((grant) => grant.startsWith(`treg.${effect}.`));

  const find = sessionTool({
    name: 'treg_find',
    description:
      'Find the Treg operations you may use, by keyword or ID, with their parameters and price. An empty query lists all.',
    effect: 'internal',
    input: z.object({
      query: z.string().trim().max(300).default(''),
      offset: z.int().min(0).default(0),
    }),
    execute: async ({ query, offset }) => {
      const rows = (await db().transaction(operations)).filter(({ id, contract: c }) =>
        [id, c.title, c.provider, c.endpoint, c.kind].some((value) =>
          value.toLowerCase().includes(query.toLowerCase()),
        ),
      );
      return {
        result: {
          total: rows.length,
          untrustedResults: rows.slice(offset, offset + 5).map(({ id, contract: c }) => ({
            id,
            tool: c.effect === 'write' ? 'treg_write' : 'treg_lookup',
            title: c.title,
            endpoint: c.endpoint,
            method: c.method,
            price: c.price,
            parameters: JSON.stringify(c.parameters).slice(0, 3000),
          })),
        },
      };
    },
  });

  const lookup = sessionTool({
    name: 'treg_lookup',
    description:
      'Call one Treg lookup at the price treg_find shows. A slow one returns pending, and its result arrives in your inbox.',
    effect: 'read',
    input: z.object({ id, input: operationInput }),
    action: ({ id, input }) =>
      db().transaction(async (tx) => {
        const contract = await operation(tx, id, 'lookup');
        if (!contract) return unavailable;
        const error = operationInputError(contract, input);
        return error ? { error } : { type: id, ...(await readiness(tx, agentId, contract.free)) };
      }),
    execute: async ({ id, input }, run) => {
      const contract = await db().transaction((tx) => operation(tx, id, 'lookup'));
      if (!contract) return { result: unavailable };
      return lookUp(run, Boolean(contract.free), async (key, ceiling) => {
        const { intentId, signal } = run;
        const output = await callOperation(
          contract,
          input,
          key,
          intentId,
          signal,
          ceiling,
          (charge, ref) => settleTreg(intentId, charge, ref),
        );
        await db().transaction((tx) => saveTregResult(tx, agentId, intentId, key, output));
        const { untrustedResult, truncated, pending, task } = output;
        return {
          actionId: intentId,
          status: pending ? (task ? 'pending' : 'unconfirmed') : 'completed',
          untrustedResult,
          truncated,
        };
      });
    },
  });

  const write = sessionTool({
    name: 'treg_write',
    description:
      'Propose one Treg operation that changes something. The outcome arrives in your inbox.',
    effect: 'outbound',
    input: z.object({ id, input: operationInput }),
    propose: async (tx, { id, input }) => {
      const contract = await operation(tx, id, 'write');
      if (!contract) return unavailable;
      const error = operationInputError(contract, input);
      if (error) return { error };
      return {
        candidate: {
          type: id,
          payload: { input, operation: contract.endpoint },
          ...(await readiness(tx, agentId)),
        },
      };
    },
  });

  const result = sessionTool({
    name: 'treg_result',
    description: 'Read the saved status and result of an earlier Treg operation of yours.',
    effect: 'read',
    input: z.object({ id, actionId: z.uuid() }),
    action: ({ id }) =>
      grants.includes(id) ? { type: id, savedTregResult: true } : { ...unavailable },
    execute: async ({ id, actionId }) => {
      const [row] = await db()
        .select({ status: tregUsage.status, untrustedResult: tregUsage.excerpt })
        .from(tregUsage)
        .innerJoin(actionIntents, eq(actionIntents.id, tregUsage.intentId))
        .where(
          and(
            eq(tregUsage.agentId, agentId),
            eq(tregUsage.intentId, actionId),
            eq(actionIntents.actionType, id),
          ),
        );
      return { result: row ?? { error: 'There is no saved result.' } };
    },
  });

  return [find, ...(has('lookup') ? [lookup] : []), ...(has('write') ? [write] : []), result];
}

export const tregTools: ToolSource = ({ agent, session }) => {
  if (inEvaluation(session)) return [];
  const grants = agent.enabledTools.filter(isCatalogCapability);
  return [
    ...agent.enabledTools.filter(isTregOperation).map((operation) => named(agent.id, operation)),
    ...(grants.length ? catalogueTools(agent.id, grants) : []),
  ];
};
