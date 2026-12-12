import { defineConfig } from '@playwright/test';

/**
 * モバイル版(.user.js)の自動検証。実機の iPhone Safari ではなく、
 * iPhone 相当の画面サイズ・タッチ設定にした Chromium 上での検証である点に注意
 * (WebKit/Safari 固有の挙動は実機で確認する)。事前に `npm run build:mobile` が必要。
 */
export default defineConfig({
  testDir: './tests/mobile',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  workers: 1,
  retries: 0,
  reporter: [['list'], ['json', { outputFile: 'test-results/mobile.json' }]],
});
