import 'server-only';

import { bearerChallenge } from '@/lib/oauth';
import { reportFailure } from '@/lib/observability/errors';
import { scopeIncludes } from '@/lib/principal';
import type { Authenticate } from '@/lib/server/mcp/handler';
import { operations } from '@/lib/server/operations';
import {
  type Operation,
  type OperationResult,
  runOperation,
} from '@/lib/server/operations/registry';
import { readLimitedText } from '@/lib/server/request-body';
import { matchRoute, queryInput, REST_PREFIX } from '@/lib/server/rest/routes';

type FailureKind = Extract<OperationResult, { ok: false }>['kind'];

const statusFor: Record<FailureKind, number> = {
  invalid_input: 400,
  scope: 403,
  not_found: 404,
  unknown_operation: 404,
  rejected: 409,
  internal: 500,
};

function failure(status: number, kind: string, message: string, headers?: HeadersInit) {
  return Response.json({ error: { kind, message } }, { status, headers });
}

async function bodyInput(request: Request) {
  const text = await readLimitedText(request);
  if (text === null) return 'too_large' as const;
  if (!text.trim()) return {};
  try {
    const body: unknown = JSON.parse(text);
    return body && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * REST adapter over the operation registry: one route per operation, matched by
 * method and path. Bearer-only; the session cookie is never consulted.
 */
export function createRestHandler(
  authenticate: Authenticate,
  registry: readonly Operation[] = operations,
) {
  return async function handleRestRequest(request: Request): Promise<Response> {
    const { pathname, searchParams } = new URL(request.url);
    const path = pathname.startsWith(REST_PREFIX) ? pathname.slice(REST_PREFIX.length) : pathname;
    const route = matchRoute(registry, request.method, path.replace(/\/+$/, '') || '/');
    if (route.kind === 'none')
      return failure(
        404,
        'unknown_operation',
        'No operation at this path. See /api/v1/openapi.json.',
      );
    if (route.kind === 'method')
      return failure(405, 'method_not_allowed', `Use ${route.allow.join(' or ')}.`, {
        Allow: route.allow.join(', '),
      });

    const authorization = request.headers.get('authorization');
    const auth = await authenticate(authorization);
    if (!auth.ok)
      return failure(
        auth.status,
        auth.status === 401 ? 'unauthorized' : 'rate_limited',
        auth.reason,
        auth.status === 401
          ? { 'WWW-Authenticate': bearerChallenge({ invalidToken: Boolean(authorization) }) }
          : { 'Retry-After': '60' },
      );

    const { operation, params } = route;
    // Refuse before reading a body the caller may not send at all.
    if (!scopeIncludes(auth.principal.scope, operation.scope))
      return failure(
        403,
        'scope',
        `This operation needs the ${operation.scope} scope. This credential has the ${auth.principal.scope} scope.`,
      );
    const input =
      operation.http.method === 'GET'
        ? queryInput(operation, searchParams)
        : await bodyInput(request);
    if (input === 'too_large')
      return failure(413, 'too_large', 'The request body is larger than 12 MB.');
    if (!input) return failure(400, 'invalid_input', 'Send a JSON object as the request body.');

    const result = await runOperation(auth.principal, registry, operation.name, {
      ...input,
      ...params,
    });
    if (result.ok) return Response.json(result.data);
    if (result.kind === 'internal') reportFailure('web.request', {}, result.error);
    return failure(statusFor[result.kind], result.kind, result.message);
  };
}
