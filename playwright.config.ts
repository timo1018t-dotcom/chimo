import { defineConfig } from '@playwright/test';

/**
 * 拡張機能の E2E。Chrome 安定版は拡張機能の自動読み込みフラグを廃止したため、
 * Playwright 同梱の Chromium(channel: 'chromium')で dist/ を読み込んでテストする。
 * 事前に `npm run build` が必要。
 */
export default defineConfig({
  testDir: './tests/e2e',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  workers: 1, // 拡張機能は永続コンテキストで動かすため直列実行
  fullyParallel: false,
  retries: 0,
  reporter: [['list'], ['json', { outputFile: 'test-results/e2e.json' }]],
  use: { trace: 'off' },
});
