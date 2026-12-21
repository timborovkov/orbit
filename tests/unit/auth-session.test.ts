import { expect, test } from 'bun:test';

import { getAdminEmailForSession } from '@/lib/auth';

const passwordAuth = {
  NODE_ENV: 'test',
  AUTH_DISABLED: 'false',
  DATABASE_URL: 'postgres://orbit:orbit_dev@127.0.0.1:5432/orbit_test',
  APP_URL: 'https://orbit.example.com',
  ORBIT_ADMIN_EMAIL: 'admin@example.com',
  ORBIT_ADMIN_PASSWORD: 'test-only-password-123456',
};

async function withEnv(values: Record<string, string>, run: () => Promise<void>) {
  const saved = Object.entries(values).map(([name]) => [name, process.env[name]] as const);
  Object.assign(process.env, values);
  try {
    await run();
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

test('a missing session token skips the sessions table', async () => {
  await withEnv(passwordAuth, async () => {
    expect(await getAdminEmailForSession(undefined)).toBeNull();
    expect(await getAdminEmailForSession('')).toBeNull();
  });
});
