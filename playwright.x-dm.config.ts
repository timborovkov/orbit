import { defineConfig } from '@playwright/test';

import { orbitTestWebServer } from './playwright.config';

const baseURL = 'http://127.0.0.1:3027';
export default defineConfig({
  testDir: './tests',
  outputDir: './test-results/x-dm',
  testMatch: 'x-dm-inbox.spec.ts',
  workers: 1,
  use: {
    baseURL,
    headless: true,
    screenshot: 'off',
    video: 'off',
    trace: 'off',
    launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE },
  },
  webServer: {
    command: 'bun run --filter @orbit/web start',
    url: baseURL + '/login',
    reuseExistingServer: false,
    env: {
      ...orbitTestWebServer.env,
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? orbitTestWebServer.env.DATABASE_URL,
      APP_URL: baseURL,
      PORT: '3027',
      HOSTNAME: '127.0.0.1',
      BUN_OPTIONS: `--preload=${require.resolve('./tests/fixtures/x/playwright-transport.ts')}`,
      X_OAUTH_CLIENT_ID: 'fixture-web-client',
      X_OAUTH_CLIENT_SECRET: 'fixture-web-secret',
    },
  },
});
