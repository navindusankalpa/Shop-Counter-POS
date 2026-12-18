import { defineConfig } from '@playwright/test';

// Captures the README screenshots with made-up demo data. Run with: npm run screenshots
export default defineConfig({
  testDir: './tests/screenshots',
  timeout: 300_000,
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
});
