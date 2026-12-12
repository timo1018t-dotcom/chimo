import { defineConfig } from '@playwright/test';

/** 性能計測(模擬環境で100回)。`npm run build:mobile` の後に `npm run bench` で実行する。 */
export default defineConfig({
  testDir: './tests/bench',
  timeout: 600_000,
  workers: 1,
  retries: 0,
  reporter: [['list']],
});
