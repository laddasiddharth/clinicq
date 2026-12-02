import { defineConfig } from 'tsup';

// Bundles src + @clinicq/shared into dist/index.js so the backend deploys on its own
// (Render/Railway: build `npm ci && npm -w backend run build`, start `npm -w backend start`).
export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  sourcemap: true,
  clean: true,
  noExternal: ['@clinicq/shared'],
});
