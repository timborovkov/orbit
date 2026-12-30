import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';

import { z } from 'zod';

const masterKeySchema = z.string().regex(/^[a-fA-F0-9]{64}$/);
function key() {
  const parsed = masterKeySchema.safeParse(process.env.ORBIT_ENCRYPTION_KEY);
  if (!parsed.success) throw new Error('Credential encryption is not configured.');
  return Buffer.from(parsed.data, 'hex');
}

/** A key for one purpose, derived from the master key so it never signs anything else. */
export function derivedKey(purpose: string) {
  return createHmac('sha256', key()).update(purpose).digest();
}

/** The key before the last rotation. It only reads what it encrypted; nothing new uses it. */
function previousKey() {
  const parsed = masterKeySchema.safeParse(process.env.ORBIT_ENCRYPTION_KEY_PREVIOUS);
  return parsed.success ? Buffer.from(parsed.data, 'hex') : null;
}

const credentialKey = (master: Buffer) =>
  Buffer.from(hkdfSync('sha256', master, '', 'orbit credentials v2', 32));
/** Names the master key a value was encrypted with, without revealing it. */
const keyId = (master: Buffer) =>
  createHmac('sha256', master).update('orbit key id').digest('hex').slice(0, 8);

/** AES-256-GCM with subject id as AAD. Used for agent keys and MCP header blobs. */
export function encryptSecret(subjectId: string, secret: string) {
  const iv = randomBytes(12);
  const master = key();
  const cipher = createCipheriv('aes-256-gcm', credentialKey(master), iv);
  cipher.setAAD(Buffer.from(subjectId));
  const encrypted = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return [
    'v2',
    keyId(master),
    iv.toString('hex'),
    cipher.getAuthTag().toString('hex'),
    encrypted.toString('hex'),
  ].join(':');
}

export function decryptSecret(subjectId: string, value: string) {
  const [version, ...parts] = value.split(':');
  const masters = [key(), previousKey()].filter((master) => master !== null);
  if (version === 'v2') {
    const [id, ...sealed] = parts;
    const master = masters.find((candidate) => keyId(candidate) === id);
    if (!master)
      throw new Error('This credential was encrypted with another ORBIT_ENCRYPTION_KEY.');
    return open(credentialKey(master), subjectId, sealed);
  }
  // v1 used the master key itself and did not name it, so each one is tried.
  if (version !== 'v1') throw new Error('Invalid credential');
  let failure: unknown;
  for (const master of masters) {
    try {
      return open(master, subjectId, parts);
    } catch (error) {
      failure ??= error;
    }
  }
  throw failure;
}

function open(secretKey: Buffer, subjectId: string, [iv, tag, data]: string[]) {
  if (!iv || !tag || !data) throw new Error('Invalid credential');
  const decipher = createDecipheriv('aes-256-gcm', secretKey, Buffer.from(iv, 'hex'));
  decipher.setAAD(Buffer.from(subjectId));
  decipher.setAuthTag(Buffer.from(tag, 'hex'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'hex')), decipher.final()]).toString(
    'utf8',
  );
}

export function encryptCredential(agentId: string, secret: string) {
  return encryptSecret(agentId, secret);
}

export function decryptCredential(agentId: string, value: string) {
  return decryptSecret(agentId, value);
}
