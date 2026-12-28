import { z } from 'zod';

import { decryptSecret } from '@/lib/runtime/secrets';
import type { TregKeySource } from '@/lib/treg';

export const tregKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(512)
  .regex(/^[\x21-\x7e]+$/);

export function environmentTregKey(value: string | undefined) {
  if (!value?.trim()) return undefined;
  const key = tregKeySchema.safeParse(value);
  if (!key.success) throw new Error('TREG_API_KEY must be a valid team token.');
  return key.data;
}

export function tregKeySource(hasOverride: boolean): TregKeySource {
  if (hasOverride) return 'agent';
  return environmentTregKey(process.env.TREG_API_KEY) ? 'environment' : 'missing';
}

export function tregCredentialSubject(agentId: string) {
  return 'treg:' + agentId;
}

export function resolveTregKey(agentId: string, encryptedKey?: string) {
  return encryptedKey
    ? decryptSecret(tregCredentialSubject(agentId), encryptedKey)
    : environmentTregKey(process.env.TREG_API_KEY);
}
