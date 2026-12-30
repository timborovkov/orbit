import { parseObservabilityEnv } from '@/lib/observability/env';
import { optionalResendApiKey, sendingEmailDomain } from '@/lib/runtime/email/settings';
import { parseFirecrawlEnv } from '@/lib/runtime/research/settings';
import { environmentTregKey } from '@/lib/runtime/treg/settings';
import { optionalXBearerToken } from '@/lib/runtime/x/settings';

/** Worker process env — shared module so web/worker both typecheck without Nest-style packages. */
function optionalHexKey(value: string | undefined, name = 'ORBIT_ENCRYPTION_KEY') {
  if (!value) return undefined;
  if (!/^[a-fA-F0-9]{64}$/.test(value)) {
    throw new Error(`${name} must be a 64-character hex string`);
  }
  return value;
}

function optionalOpenRouterKey(value: string | undefined) {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed || /\s/.test(trimmed) || trimmed.length > 512) {
    throw new Error('OPENROUTER_API_KEY must be a non-empty key without spaces');
  }
  return trimmed;
}

function optionalPort(value: string | undefined) {
  if (!value?.trim()) return undefined;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('BROWSER_LIVE_PORT must be a port number');
  return port;
}

export function parseWorkerEnv(input: Record<string, string | undefined>) {
  parseFirecrawlEnv(input);
  environmentTregKey(input.TREG_API_KEY);
  const databaseUrl = input.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required');
  try {
    new URL(databaseUrl);
  } catch {
    throw new Error('DATABASE_URL must be a valid URL');
  }
  const workerId = input.ORBIT_WORKER_ID?.trim();
  if (workerId !== undefined && (workerId.length < 1 || workerId.length > 120)) {
    throw new Error('ORBIT_WORKER_ID must be 1–120 characters');
  }
  return {
    DATABASE_URL: databaseUrl,
    ORBIT_ENCRYPTION_KEY: optionalHexKey(input.ORBIT_ENCRYPTION_KEY),
    ORBIT_ENCRYPTION_KEY_PREVIOUS: optionalHexKey(
      input.ORBIT_ENCRYPTION_KEY_PREVIOUS,
      'ORBIT_ENCRYPTION_KEY_PREVIOUS',
    ),
    OPENROUTER_API_KEY: optionalOpenRouterKey(input.OPENROUTER_API_KEY),
    RESEND_API_KEY: optionalResendApiKey.parse(input.RESEND_API_KEY),
    RESEND_SENDING_DOMAIN: sendingEmailDomain(input.RESEND_SENDING_DOMAIN),
    X_BEARER_TOKEN: optionalXBearerToken.parse(input.X_BEARER_TOKEN),
    ORBIT_WORKER_ID: workerId === '' ? undefined : workerId,
    BROWSER_LIVE_PORT: optionalPort(input.BROWSER_LIVE_PORT),
    observability: parseObservabilityEnv(input),
  };
}

export function workerEnvConfig() {
  return parseWorkerEnv(process.env);
}
