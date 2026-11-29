import { z } from 'zod';

import { readTextBody } from '@/lib/runtime/read-text-body';
import { isTregOperation, type TregOperation } from '@/lib/treg';

const query = z.string().trim().min(1).max(500);
const search = z.object({ q: query, limit: z.number().int().positive().optional() });

export const tregInputs = {
  'treg.web.search': search.extend({ contents: z.boolean().optional() }),
  'treg.google.serp.organic': search.extend({
    country: z.string().length(2).optional(),
    language: query.optional(),
    ai_overview: z.boolean().optional(),
  }),
  'treg.people.search': search
    .partial()
    .extend({
      company_domain: z.hostname().optional(),
      title: query.optional(),
      full_name: query.optional(),
      country: query.optional(),
      location: query.optional(),
      keywords: z.array(query).max(50).optional(),
      cursor: z.string().max(4096).optional(),
    })
    .refine(
      (v) => Boolean(v.q || v.company_domain || v.title || v.full_name),
      'Supply a person description, name, title or company domain.',
    ),
  'treg.companies.enrich': z
    .object({
      domain: z.hostname().optional(),
      website: query.optional(),
      name: query.optional(),
      linkedin_url: query.optional(),
      linkedin_handle: query.optional(),
      email: z.email().optional(),
    })
    .refine((v) => Object.keys(v).length > 0, 'Identify the company.'),
  'treg.people.email.verify': z.object({ email: z.email().max(254) }),
} satisfies Record<TregOperation, z.ZodType>;

export async function callTreg(
  operation: TregOperation,
  input: unknown,
  key: string,
  intentId: string,
  signal: AbortSignal,
  fetchRequest: typeof fetch = fetch,
  usage?: {
    ceiling: number | null;
    onCost: (charge: string | null, callId: string | null) => Promise<void>;
  },
) {
  if (!isTregOperation(operation)) throw new Error('Unknown Treg operation.');
  const body = tregInputs[operation].parse(input);
  const response = await fetchRequest('https://treg.to/call/' + operation, {
    method: 'POST',
    headers: {
      'X-Treg-Token': key,
      ...(typeof usage?.ceiling === 'number'
        ? { 'X-Treg-Route-Max-Cost': String(usage.ceiling / 1_000_000) }
        : {}),
      'Idempotency-Key': intentId,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
  });
  if (usage && !response.headers.has('X-Treg-Async'))
    await usage.onCost(
      response.headers.get('X-Treg-Cost-Micro') ??
        (response.status >= 400 && response.status < 500 && ![409, 410].includes(response.status)
          ? '0'
          : null),
      response.headers.get('X-Treg-Call-Id'),
    );
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('Treg request failed.');
  }
  const payload = z
    .object({ output: z.json().nonoptional() })
    .parse(JSON.parse(await readTextBody(response.body, 2_000_000, 'Treg response')));
  const text = JSON.stringify(payload.output)
    .replaceAll(JSON.stringify(key).slice(1, -1), '[redacted]')
    .replaceAll(encodeURIComponent(key), '[redacted]');
  return { untrustedResult: text.slice(0, 16_000), truncated: text.length > 16_000 };
}
