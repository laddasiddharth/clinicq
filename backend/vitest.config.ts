import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';

export default defineConfig(({ mode }) => {
  const fileEnv = loadEnv(mode, process.cwd(), '');
  const testDbUrl = process.env.DATABASE_URL_TEST ?? fileEnv.DATABASE_URL_TEST ?? '';

  return {
    test: {
      environment: 'node',
      include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
      // DB tests share one database: run files one at a time.
      fileParallelism: false,
      env: {
        NODE_ENV: 'test',
        DATABASE_URL_TEST: testDbUrl,
        // Tests never touch the dev database.
        DATABASE_URL: testDbUrl || 'postgresql://invalid:invalid@localhost:1/none',
        JWT_SECRET: 'test-secret-test-secret-test-secret-123',
        WEB_ORIGIN: 'http://localhost:3000',
      },
    },
  };
});
