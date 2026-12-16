import { defineConfig } from '@playwright/test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export default defineConfig({
  testDir: './e2e',
  outputDir: join(tmpdir(), 'obt-playwright-' + process.pid),
  reporter: 'list',
  use: {
    baseURL: 'https://dashboard.test',
    serviceWorkers: 'block',
    reducedMotion: 'reduce',
    launchOptions: { args: ['--enable-unsafe-swiftshader'] }
  }
});
