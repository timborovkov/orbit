import 'server-only';

import { z } from 'zod';

import type { HttpMethod, Operation } from '@/lib/server/operations/registry';

export const REST_PREFIX = '/api/v1';

type JsonSchema = {
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  [key: string]: unknown;
};

/** The JSON Schema of an operation's input, without the `$schema` marker. */
export function inputSchema(operation: Operation): JsonSchema {
  const { $schema: _schema, ...schema } = z.toJSONSchema(operation.input, { io: 'input' });
  return schema as JsonSchema;
}

export function pathParameters(path: string) {
  return [...path.matchAll(/\{(\w+)\}/g)].map((match) => match[1]);
}

function pattern(path: string) {
  return new RegExp(`^${path.replace(/\{\w+\}/g, '([^/]+)')}$`);
}

export type RouteMatch =
  | { kind: 'operation'; operation: Operation; params: Record<string, string> }
  | { kind: 'method'; allow: HttpMethod[] }
  | { kind: 'none' };

/** Finds the operation for a method and a path relative to /api/v1. */
export function matchRoute(
  registry: readonly Operation[],
  method: string,
  path: string,
): RouteMatch {
  const allow: HttpMethod[] = [];
  for (const operation of registry) {
    const found = pattern(operation.http.path).exec(path);
    if (!found) continue;
    if (operation.http.method !== method) {
      allow.push(operation.http.method);
      continue;
    }
    const names = pathParameters(operation.http.path);
    const params: Record<string, string> = {};
    for (const [index, name] of names.entries()) {
      try {
        params[name] = decodeURIComponent(found[index + 1]);
      } catch {
        params[name] = found[index + 1];
      }
    }
    return { kind: 'operation', operation, params };
  }
  return allow.length ? { kind: 'method', allow } : { kind: 'none' };
}

function typesOf(schema: JsonSchema | undefined) {
  const type = schema?.type;
  return Array.isArray(type) ? type : type ? [type] : [];
}

/** Query strings carry text; numbers and booleans are converted when the input field expects them. */
export function queryInput(operation: Operation, query: URLSearchParams) {
  const properties = inputSchema(operation).properties ?? {};
  const input: Record<string, unknown> = {};
  for (const [key, value] of query) {
    const types = typesOf(properties[key]);
    if ((types.includes('integer') || types.includes('number')) && /^-?\d+(\.\d+)?$/.test(value))
      input[key] = Number(value);
    else if (types.includes('boolean') && (value === 'true' || value === 'false'))
      input[key] = value === 'true';
    else input[key] = value;
  }
  return input;
}
