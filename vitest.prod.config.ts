import { defineConfig } from 'vitest/config';

// 本番の認証サーバーに対する通し確認だけを実行する設定(通常の npm test には含めない)。
export default defineConfig({
  test: {
    include: ['tests/prod/**/*.test.ts'],
    environment: 'node',
  },
});
