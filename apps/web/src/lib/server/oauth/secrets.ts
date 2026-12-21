import 'server-only';

import { createHash, randomBytes } from 'node:crypto';

/** Codes and tokens are stored only as SHA-256 hashes. */
export function hashSecret(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

export function generateSecret(prefix: string) {
  return `${prefix}${randomBytes(32).toString('base64url')}`;
}
