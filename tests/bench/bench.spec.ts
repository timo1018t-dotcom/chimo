import { expect, test } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { arch, cpus, platform, release, totalmem } from 'node:os';
import { resolve } from 'node:path';
import { intervals, stats, summarize } from '../../src/core/metrics';
import type { MetricRecord } from '../../src/types';
import { installUserscript, IPHONE, launchBrowser, startServer, tid } from '../mobile/support';

const N = Number(process.env['BENCH_RUNS'] ?? 100);
const APP = resolve(process.cwd(), 'dist-mobile/StockAssist-Mobile.dev.user.js');
const GOAL_MS = 2000;

const fmt = (x: number | undefined) => (x === undefined || Number.isNaN(x) ? '-' : x.toFixed(1));

test(`性能計測: 模擬環境で購入フローを${N}回実行する`, async () => {
  const browser = await launchBrowser();
  const server = await startServer();
  const store = { data: new Map<string, string>() };
  store.data.set('stock-assist:ui-prefs', JSON.stringify({ expanded: true, tutorialDone: true }));
  store.data.set('stock-assist:schema', '1');
  const context = await browser.newContext({ ...IPHONE });
  await installUserscript(context, APP, store);
  const page = await context.newPage();
  await page.goto(server.url);
  await page.waitForFunction(() => !!(window as any).__stockAssist);

  // ---- 購入フロー(T0〜T5)を N 回 ----
  const records: MetricRecord[] = await page.evaluate(async (n) => {
    const app = (window as any).__stockAssist;
    await app.rt.store.clearMetrics();
    const sc = app.scenarios.find((s: any) => s.id === 'normal');
    for (let i = 0; i < n; i++) {
      const session = await app.runDemo(sc, { restockInMs: 300, queueMs: 200 });
      const t0 = performance.now();
      for (;;) {
        const run = await app.rt.store.getRun();
        if (!run.running || performance.now() - t0 > 15_000) break;
        await new Promise((r) => setTimeout(r, 20));
      }
      await session.end();
    }
    return await app.rt.store.getMetrics();
  }, N);

  // ---- 操作の反応時間(Playwright の待ち時間を含むので、実際より少し長めに出る) ----
  await page.reload();
  await page.waitForFunction(() => !!(window as any).__stockAssist);
  const ui = { panel: [] as number[], tab: [] as number[], saveSettings: [] as number[] };
  for (let i = 0; i < 20; i++) {
    let t = Date.now();
    await tid(page, 'tab-settings').click();
    await tid(page, 'f-url').waitFor();
    ui.tab.push(Date.now() - t);
    await tid(page, 'f-keyword').fill(`計測用${i}`);
    await tid(page, 'f-url').fill('https://www.mellojoyjapan.com/products/bench');
    t = Date.now();
    await tid(page, 'save').click();
    await tid(page, 'flash').waitFor();
    ui.saveSettings.push(Date.now() - t);
    await tid(page, 'tab-main').click();
  }
  const panelMs: number[] = [];
  for (let i = 0; i < 10; i++) {
    const p = await context.newPage();
    const t = Date.now();
    await p.goto(server.url);
    await p.locator('#stock-assist-host >> [data-testid=collapse]').waitFor();
    panelMs.push(Date.now() - t);
    await p.close();
  }
  ui.panel = panelMs;

  await context.close();
  await browser.close();
  await server.close();

  // ---- 集計 ----
  const sum = summarize(records);
  const okCount = records.filter((r) => r.ok).length;
  const per = (name: 'restockToDetect' | 'detectToCart' | 'detectToCheckout' | 'total') =>
    records.filter((r) => r.ok).map((r) => intervals(r.timestamps)[name]).filter((x): x is number => x !== null);
  const rows = (
    [
      ['在庫復活から検知まで (T0→T1)', 'restockToDetect'],
      ['検知からカート追加まで (T1→T3)', 'detectToCart'],
      ['検知からチェックアウト到達まで (T1→T4)', 'detectToCheckout'],
      ['全体 (T0→T5: 通知完了まで)', 'total'],
    ] as const
  ).map(([label, key]) => ({ label, key, s: stats(per(key)) }));

  const uiStats = { panel: stats(ui.panel), tab: stats(ui.tab), save: stats(ui.saveSettings) };
  const goalMet = sum.intervals['detectToCheckout']!.max < GOAL_MS;

  const env = {
    date: new Date().toISOString(),
    os: `${platform()} ${release()} ${arch()}`,
    cpu: cpus()[0]?.model ?? 'unknown',
    memGB: Math.round(totalmem() / 1e9),
    browser: 'Chromium(Playwright同梱)・iPhone相当の画面サイズ(390x844)・headless',
    node: process.version,
  };

  mkdirSync('release', { recursive: true });
  writeFileSync('release/benchmark.json', JSON.stringify({ env, runs: records.length, ok: okCount, successRate: sum.successRate, intervals: Object.fromEntries(rows.map((r) => [r.key, r.s])), ui: uiStats, goalMs: GOAL_MS, goalMet }, null, 2));

  const md = `# 性能計測レポート (BENCHMARK_REPORT.md)

計測日時: ${env.date}

> **これは模擬ストアでの計測です。実在の店舗での購入実績・処理速度ではありません。**
> 実機のiPhoneは、この計測を行ったPCより遅い可能性が高く、実店舗ではサイト側の処理・通信・順番待ち・購入制限が加わります。**数値は開発目標に対する自己評価であり、購入成功や速度を保証するものではありません。**

## 計測条件
| 項目 | 内容 |
|---|---|
| 対象 | アプリ内の模擬ストア(デモ「通常の購入フロー」)。実店舗・外部サイトへはアクセスしていません |
| 回数 | ${records.length} 回(連続実行) |
| 環境 | ${env.os} / ${env.cpu} / メモリ約${env.memGB}GB |
| ブラウザ | ${env.browser} |
| Node.js | ${env.node} |
| 模擬ストアの設定 | 在庫復活: 開始の0.3秒後 / 順番待ち: 0.2秒 / 通信遅延: なし / 価格上限内 |
| T0 | 模擬ストアが在庫を「あり」に切り替えた瞬間(模擬ストア自身が記録) |
| T1 | 購入アシストが在庫ありを検知した時刻 |
| T2 | 商品確認(商品・価格・数量の確認)完了 |
| T3 | カート追加の反映を確認した時刻 |
| T4 | チェックアウト画面に到達した時刻 |
| T5 | 画面通知の表示を終えた時刻(通知音の再生は含まない) |

## 結果(購入フロー)
成功: **${okCount} / ${records.length}**(成功率 **${(sum.successRate * 100).toFixed(1)}%**)。成功 = 支払い画面まで到達して、決済をユーザーに引き渡した回。

| 区間 | 回数 | 平均 ms | 中央値 ms | P95 ms | 最大 ms | 最小 ms |
|---|---|---|---|---|---|---|
${rows.map((r) => `| ${r.label} | ${r.s.count} | ${fmt(r.s.mean)} | ${fmt(r.s.median)} | ${fmt(r.s.p95)} | ${fmt(r.s.max)} | ${fmt(r.s.min)} |`).join('\n')}

### 開発目標の評価
- 目標: **在庫検知からチェックアウト到達まで 2秒以内**(模擬環境)
- 結果: 最大 ${fmt(sum.intervals['detectToCheckout']!.max)} ms / P95 ${fmt(sum.intervals['detectToCheckout']!.p95)} ms → **${goalMet ? '全回で達成(模擬環境・このPC)' : '未達の回あり'}**
- 検知(T0→T1)は、変化を受け取ってから処理する方式(DOMの変化の通知)のため、短時間で済んでいます。iPhone実機・実店舗での値は別途測定が必要です(**未測定**)。

## 結果(画面操作の反応)
Playwright の操作待ちを含むため、実際より少し長めに出ます(上限の目安)。

| 項目 | 回数 | 平均 ms | 中央値 ms | P95 ms | 最大 ms | 目標 |
|---|---|---|---|---|---|---|
| パネル表示(ページ読み込みから表示まで) | ${uiStats.panel.count} | ${fmt(uiStats.panel.mean)} | ${fmt(uiStats.panel.median)} | ${fmt(uiStats.panel.p95)} | ${fmt(uiStats.panel.max)} | 1秒以内 |
| タブ切り替え(タップから画面表示まで) | ${uiStats.tab.count} | ${fmt(uiStats.tab.mean)} | ${fmt(uiStats.tab.median)} | ${fmt(uiStats.tab.p95)} | ${fmt(uiStats.tab.max)} | 200ms以内 |
| 設定保存(タップから完了表示まで) | ${uiStats.save.count} | ${fmt(uiStats.save.mean)} | ${fmt(uiStats.save.median)} | ${fmt(uiStats.save.p95)} | ${fmt(uiStats.save.max)} | 300ms以内 |

## 注意
- 保存先は GM ストレージの代替(メモリ上)で測っています。実機の Userscripts の保存速度は**未測定**です。
- 初回セットアップ5分以内の目標は、実機での導入手順の実測が必要なため**未評価**です。
`;
  writeFileSync('release/BENCHMARK_REPORT.md', md);

  expect(records.length).toBe(N);
  expect(okCount).toBeGreaterThanOrEqual(Math.floor(N * 0.99));
  expect(goalMet).toBe(true);
});
