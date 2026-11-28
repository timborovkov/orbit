import { fileURLToPath } from 'node:url';

import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  outputDir: './test-results/approvals',
  testMatch: 'approvals-screenshots.spec.ts',
  workers: 1,
  use: {
    baseURL: 'http://127.0.0.1:3002',
    launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE },
  },
  webServer: {
    command: 'bun run --filter @orbit/web start',
    url: 'http://127.0.0.1:3002/health',
    timeout: 180000,
    reuseExistingServer: false,
    env: {
      BUN_OPTIONS: `--preload=${fileURLToPath(new URL('./tests/fixtures/x/playwright-transport.ts', import.meta.url))}`,
      NODE_ENV: 'production',
      PORT: '3002',
      DATABASE_URL: 'postgres://orbit:orbit_dev@127.0.0.1:5432/orbit_test',
      APP_URL: 'http://127.0.0.1:3002',
      HOSTNAME: '127.0.0.1',
      AUTH_DISABLED: 'false',
      ORBIT_ADMIN_EMAIL: 'admin@example.com',
      ORBIT_ADMIN_PASSWORD: 'test-only-password-123456',
      OPENROUTER_API_KEY: '',
      X_OAUTH_CLIENT_ID: 'fixture-web-client',
      X_OAUTH_CLIENT_SECRET: 'fixture-web-secret',
      ORBIT_ENCRYPTION_KEY: 'a'.repeat(64),
    },
  },
});
