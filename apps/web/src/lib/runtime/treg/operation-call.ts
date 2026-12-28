import { z } from 'zod';

import { readTextBody } from '@/lib/runtime/read-text-body';
import { verifyContract } from '@/lib/runtime/treg/catalog';
import { callFreeFirst, type OnTregCost } from '@/lib/runtime/treg/free-calls';
import { atPath, storeTregMedia, type TregOutput } from '@/lib/runtime/treg/results';
import type { TregContract } from '@/lib/treg';

export const operationInput = z
  .strictObject({
    query: z.record(z.string().max(100), z.union([z.string(), z.number(), z.boolean()])).optional(),
    body: z.json().optional(),
  })
  .refine((value) => JSON.stringify(value).length <= 32_000, 'Input exceeds 32 KB.');
export type OperationInput = z.infer<typeof operationInput>;

function fields(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function validateFields(
  spec: Record<string, unknown>,
  values: Record<string, unknown>,
  location: string,
) {
  for (const name of Object.keys(values)) {
    if (!Object.hasOwn(spec, name)) return 'Unknown ' + location + ' parameter: ' + name;
  }
  for (const [name, raw] of Object.entries(spec)) {
    const field = fields(raw);
    if (!field) continue;
    const value = values[name];
    if (!Object.hasOwn(values, name)) {
      if (field.required === true) return 'Missing ' + location + ' parameter: ' + name;
      continue;
    }
    if (Array.isArray(field.enum) && !field.enum.includes(value))
      return 'Invalid option for ' + name;
    const type = field.type;
    if (
      (type === 'integer' && !Number.isInteger(value)) ||
      (type === 'number' && typeof value !== 'number') ||
      (type === 'string' && typeof value !== 'string') ||
      (type === 'boolean' && typeof value !== 'boolean') ||
      (type === 'array' && !Array.isArray(value)) ||
      (type === 'object' && !fields(value))
    )
      return 'Invalid type for ' + name;
    if (
      typeof value === 'number' &&
      ((typeof field.min === 'number' && value < field.min) ||
        (typeof field.max === 'number' && value > field.max))
    )
      return 'Value outside the range for ' + name;
  }
}
export function operationInputError(contract: TregContract, input: OperationInput) {
  if (contract.method === 'GET' && input.body !== undefined)
    return 'GET operations accept query parameters.';
  const p = contract.parameters;
  if (contract.privateBinding || !Object.keys(p).length) return;
  const queryFields = { ...fields(p.queryParams), ...fields(p.pathParams) };
  const queryError = validateFields(queryFields, input.query ?? {}, 'query');
  if (queryError) return queryError;
  const bodyFields = fields(p.body);
  if (bodyFields) {
    if (input.body !== undefined && !fields(input.body))
      return 'This operation expects a JSON object.';
    return validateFields(bodyFields, fields(input.body) ?? {}, 'body');
  }
}
export async function callOperation(
  contract: TregContract,
  input: OperationInput,
  key: string,
  intentId: string,
  signal: AbortSignal,
  ceiling: number | null,
  onCost: OnTregCost,
): Promise<TregOutput> {
  let current: TregContract;
  try {
    const invalid = operationInputError(contract, input);
    if (invalid) throw new Error(invalid);
    current = await verifyContract(contract, key);
  } catch (error) {
    await onCost('0', null);
    throw error;
  }
  const { response, charge } = await callFreeFirst(
    contract.endpoint,
    contract.effect === 'lookup' && Boolean(current.free),
    ceiling,
    (endpoint, free) => {
      const url = new URL(
        'https://treg.to/call/' + endpoint + (contract.privateBinding ? contract.path : ''),
      );
      for (const [name, value] of Object.entries(input.query ?? {}))
        url.searchParams.append(name, String(value));
      return fetch(url, {
        method: contract.method,
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
        headers: {
          'X-Treg-Token': key,
          'Idempotency-Key': free ? intentId + ':free' : intentId,
          'Content-Type': 'application/json',
          ...(free || ceiling === null
            ? {}
            : { 'X-Treg-Route-Max-Cost': String(ceiling / 1_000_000) }),
        },
        body: input.body === undefined ? undefined : JSON.stringify(input.body),
      });
    },
    onCost,
  );
  const callId = response.headers.get('X-Treg-Call-Id');
  const pending = response.headers.has('X-Treg-Async') && contract.async;
  const held = response.headers.get('X-Treg-Cost-Micro');
  const reservedMicro =
    pending && held && /^\d+$/.test(held) && Number.isSafeInteger(Number(held))
      ? Number(held)
      : undefined;
  await onCost(pending ? null : charge, callId);
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('Treg operation failed.');
  }
  const type = response.headers.get('content-type') ?? '';
  if (!type.includes('json') && !type.startsWith('text/') && response.body) {
    const mediaKey = await storeTregMedia(response, intentId);
    return {
      untrustedResult: 'Media saved in Treg activity.',
      mediaKey,
      callId,
      pending,
      truncated: false,
    };
  }
  const text = await readTextBody(response.body, 2_000_000, 'Treg response');
  const parsed: unknown = type.includes('json') && text ? JSON.parse(text) : text;
  const output = JSON.stringify(
    parsed && typeof parsed === 'object' && 'output' in parsed ? parsed.output : parsed,
  )
    .replaceAll(JSON.stringify(key).slice(1, -1), '[redacted]')
    .replaceAll(encodeURIComponent(key), '[redacted]');
  const task =
    contract.continuation &&
    (atPath(parsed, contract.continuation.id_from) ??
      atPath(atPath(parsed, 'output'), contract.continuation.id_from));
  return {
    untrustedResult: output.slice(0, 16000),
    reservedMicro,
    callId,
    task:
      typeof task === 'string' || typeof task === 'number' ? String(task).slice(0, 500) : undefined,
    pending,
    truncated: output.length > 16000,
  };
}
