import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { defineConfig } from '@playwright/test';

/**
 * End-to-end test (5.4, D-48): the built backend and frontend against the test database.
 * Build first (`npm run build`); the backend's DB must have its migrations applied.
 * Ports are the defaults the frontend build was made for (API_ORIGIN, NEXT_PUBLIC_SOCKET_URL),
 * so stop `npm run dev` before running it.
 */

// CI puts DATABASE_URL_TEST in the job env; locally it comes from backend/.env.
const backendEnvFile = new URL('../backend/.env', import.meta.url);
const fileEnv = existsSync(backendEnvFile) ? parseEnv(readFileSync(backendEnvFile, 'utf8')) : {};
const testDbUrl = process.env.DATABASE_URL_TEST || fileEnv.DATABASE_URL_TEST;
if (!testDbUrl) throw new Error('DATABASE_URL_TEST is not set (backend/.env or the environment)');

export const WEB_URL = 'http://localhost:3000';
export const API_URL = 'http://localhost:4000';

export default defineConfig({
  testDir: './tests',
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  timeout: 60_000,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: WEB_URL,
    // The installed Chrome (GitHub's runners have it): no browser download needed.
    channel: 'chrome',
    locale: 'en-IN',
    trace: 'retain-on-failure',
  },
  webServer: [
    {
      name: 'backend',
      command: 'npm -w backend run e2e:seed && npm -w backend start',
      cwd: '..',
      url: `${API_URL}/health`,
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        NODE_ENV: 'test',
        NOTIFIER: 'test', // codes go to GET /test/outbox (D-48)
        REQUIRE_OTP: 'true',
        PORT: '4000',
        DATABASE_URL: testDbUrl,
        DIRECT_URL: testDbUrl,
        DATABASE_URL_TEST: testDbUrl,
        JWT_SECRET: 'e2e-only-secret-e2e-only-secret-e2e',
        WEB_ORIGIN: WEB_URL,
        WEB_URL,
        JOBS_ENABLED: 'false',
        TELEGRAM_POLLING: 'false',
        LOG_LEVEL: 'warn',
      },
    },
    {
      name: 'frontend',
      command: 'npm -w frontend start',
      cwd: '..',
      url: WEB_URL,
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
