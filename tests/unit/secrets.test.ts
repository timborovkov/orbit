import { afterEach, beforeEach, expect, test } from 'bun:test';
import { createCipheriv, randomBytes } from 'node:crypto';

import { decryptSecret, encryptSecret } from '@/lib/runtime/secrets';
import { parseWorkerEnv } from '@/lib/worker-env';

const saved = { ...process.env };
const [oldKey, newKey] = ['a'.repeat(64), 'b'.repeat(64)] as const;
beforeEach(() => {
  process.env.ORBIT_ENCRYPTION_KEY = oldKey;
  delete process.env.ORBIT_ENCRYPTION_KEY_PREVIOUS;
});
afterEach(() => {
  for (const name of ['ORBIT_ENCRYPTION_KEY', 'ORBIT_ENCRYPTION_KEY_PREVIOUS']) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
});

/** The format before keys were derived and named. */
function v1(subject: string, secret: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(oldKey, 'hex'), iv);
  cipher.setAAD(Buffer.from(subject));
  const data = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('hex'), cipher.getAuthTag().toString('hex'), data.toString('hex')].join(
    ':',
  );
}

test('credentials stay readable across the format change and a key rotation', () => {
  const values = [v1('agent', 'secret'), encryptSecret('agent', 'secret')];
  expect(values[1]).toMatch(/^v2:[0-9a-f]{8}:/);
  for (const value of values) {
    expect(decryptSecret('agent', value)).toBe('secret');
    expect(() => decryptSecret('other', value)).toThrow();
  }
  process.env.ORBIT_ENCRYPTION_KEY = newKey;
  for (const value of values) expect(() => decryptSecret('agent', value)).toThrow();
  process.env.ORBIT_ENCRYPTION_KEY_PREVIOUS = oldKey;
  for (const value of values) expect(decryptSecret('agent', value)).toBe('secret');
  const renewed = encryptSecret('agent', 'secret');
  delete process.env.ORBIT_ENCRYPTION_KEY_PREVIOUS;
  expect(decryptSecret('agent', renewed)).toBe('secret');
});

test('the worker refuses a malformed previous key', () => {
  const DATABASE_URL = 'postgres://localhost/orbit';
  expect(() => parseWorkerEnv({ DATABASE_URL, ORBIT_ENCRYPTION_KEY_PREVIOUS: 'short' })).toThrow(
    'ORBIT_ENCRYPTION_KEY_PREVIOUS',
  );
});
