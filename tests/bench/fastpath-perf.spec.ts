import { test } from '@playwright/test';
import { build } from 'esbuild';
import { mkdirSync, writeFileSync } from 'node:fs';
import { cpus, platform, release } from 'node:os';
import { resolve } from 'node:path';
import { Service } from '../../src/background/service';
import { createEntry } from '../../src/core/log';
import { kvArea } from '../../src/mobile/storage/kvArea';
import type { Kv } from '../../src/mobile/storage/kv';
import { Store } from '../../src/storage/store';
import { LIVE_PRODUCT, makeEnv } from '../unit/helpers';
import { chromium } from '@playwright/test';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { installUserscript, IPHONE, tid } from '../mobile/support';

/** 外へ出る通信が万一あっても名前解決で失敗させる(偽のお店は Playwright が中で返すので、名前解決は要らない) */
function launchIsolated() {
  const exe = process.env['STOCK_ASSIST_CHROMIUM'] ?? join(homedir(), 'pw-chromium', 'chrome.exe');
  return chromium.launch({ ...(existsSync(exe) ? { executablePath: exe } : { channel: 'chromium' as const }), headless: true, args: ['--host-resolver-rules=MAP * ~NOTFOUND'] });
}

/**
 * v1.4.9 の高速モードの処理別の所要時間(模擬環境)。本物のお店には一切接続しない。
 *   (A) 実際の dev ビルドを、偽のお店(www.mellojoyjapan.com を Playwright で差し替え)で動かし、
 *       販売開始 → 高速モード → 検出 → 直接チェックアウト → チェックアウト画面到達 までを、ページに仕込んだ計測で記録する。
 *       お店の応答時間は、実機ログ(12-11)の値から抽選する。
 *   (B) 判定処理(一覧の読み取り・商品名の一致・種類の選択)を、同じブラウザで単体計測する。
 *   (C) 状態・ログの保存(Service の順番待ち + kvArea + GM 相当)を、保存の遅さを変えて計測する。
 * 実行: npm run build:mobile のあと、npx playwright test -c playwright.bench.config.ts fastpath-perf
 * 結果: test-results/fastpath-perf.json(生データと集計)
 */

const N = Number(process.env['PERF_RUNS'] ?? 30);
const APP = resolve(process.cwd(), 'dist-mobile/StockAssist-Mobile.dev.user.js');
const ORIGIN = 'https://www.mellojoyjapan.com';
const COLL = `${ORIGIN}/collections/mellojoy-%E5%8D%95%E5%93%81`;

// 実機ログ(2026-12-11 10:46〜11:09、v1.4.8/1.4.9)で観測した、お店の応答時間(ms)
const HTML_LAT = [797, 454, 449, 616, 847, 646, 993, 1025, 620, 668, 616, 594, 716, 519, 650, 635, 458, 652, 621, 446, 426, 627, 622, 448, 484, 412, 905];
const JSON_LAT = [432, 375, 390, 386, 374, 380, 395, 392, 370, 387, 411];
const PJS_LAT = [390, 403];
const pick = (a: number[]) => a[Math.floor(Math.random() * a.length)] as number;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ 偽のお店のページ
const filler = (n: number) => `<script>/*${'x'.repeat(n)}*/</script>`;
const card = (i: number, title: string, handle: string) =>
  `<li class="grid__item"><div class="card-wrapper product-card-wrapper"><div class="card card--standard"><div class="card__inner"><div class="card__media"><img src="//cdn.example/${i}.jpg" alt="${title}" width="533" height="533" loading="lazy"></div></div><div class="card__content"><h3 class="card__heading h5"><a href="/products/${handle}" class="full-unstyled-link">${title}</a></h3><div class="price"><span class="price-item price-item--regular">¥2,899</span></div></div></div></div></li>`;
const OLD = [
  ['Mellojoy - ムースクリーム-クリスマスジンジャーブレッドシリーズ【Z094】', 'mellojoy-z094'],
  ['Mellojoy -もちもちもち - クリスマス ストッキングのクリームわん【Z095】', 'mellojoy-z095'],
  ['Mellojoy -もちもちもち - クリスマスイブの大変身！【Z095-1】', 'mellojoy-z095-1'],
  ['Mellojoy - Melloyaスターウィッシュツリー ぬいぐるみブリスター', 'mellojoy-tree'],
];
const NEW = [...Array.from({ length: 9 }, (_, i) => [`Mellojoy - ムースクリーム - 新作${i}【A05${i}】【開封後のキャンセルができません】`, `mellojoy-a05${i}`]), ['Mellojoy - ムースクリーム - メロジョイトーストスティック、集合！【A044】【開封後のキャンセルができません】', 'mellojoy-toast-a044']];
const items = (appeared: boolean) => (appeared ? [...NEW, ...OLD] : OLD);
// 本物の一覧ページに近い大きさ(約300KB)にする
const listingHtml = (appeared: boolean) =>
  `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>単品</title>${filler(120_000)}<style>${'.c{color:red}'.repeat(4000)}</style></head><body><header>${'<a href="/pages/x">メニュー</a>'.repeat(60)}</header><main><ul class="product-grid">${items(appeared)
    .map(([t, h], i) => card(i, t as string, h as string))
    .join('')}</ul></main>${filler(100_000)}</body></html>`;
const variantsOf = (id: number, avail: boolean) => [{ id, title: '1 * ボックス', option1: '1 * ボックス', available: avail, price: '2899.00', sku: `SKU${id}` }];
const productsJson = (appeared: boolean) =>
  JSON.stringify({
    products: items(appeared).map(([t, h], i) => ({ id: 9000 + i, title: t, handle: h, body_html: '<p>' + 'ムースクリーム。'.repeat(80) + '</p>', vendor: 'Mellojoy', product_type: 'blindbox', tags: ['new'], variants: variantsOf(70000 + i, true), images: [{ src: `//cdn.example/${i}.jpg` }] })),
  });
const checkoutHtml = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>チェックアウト</title>${filler(150_000)}</head><body><main><h1>お支払い</h1><form><input name="email"></form></main></body></html>`;

// ------------------------------------------------------------------ ページに仕込む計測(本体のコードは変えない)
const INSTRUMENT = `
(() => {
  const P = () => performance.now();
  const pageId = Math.random().toString(36).slice(2);
  const buf = [];
  const push = (r) => { r.page = pageId; r.origin = performance.timeOrigin; r.path = location.pathname; buf.push(r); };
  const kind = (u) => u.includes('/products.json') ? 'json' : /\\/products\\/[^/?]+\\.js/.test(u) ? 'pjs' : /\\/cart\\.js/.test(u) ? 'cart' : 'html';
  const of = window.fetch.bind(window);
  const meta = new WeakMap();
  window.fetch = async (input, init) => {
    const url = String(input); const r = { t: 'fetch', k: kind(url), start: P() };
    push(r);
    try { const res = await of(input, init); r.headers = P(); r.status = res.status; meta.set(res, r); return res; }
    catch (e) { r.error = String(e && e.message || e); r.headers = P(); throw e; }
  };
  const ot = Response.prototype.text;
  Response.prototype.text = async function () { const r = meta.get(this); const a = P(); const t = await ot.call(this); if (r) { r.bodyStart = a; r.bodyEnd = P(); r.bytes = t.length; } return t; };
  Response.prototype.json = async function () { const r = meta.get(this); const a = P(); const t = await ot.call(this); const b = P(); const v = JSON.parse(t); if (r) { r.bodyStart = a; r.bodyEnd = b; r.parseEnd = P(); r.bytes = t.length; } return v; };
  const op = DOMParser.prototype.parseFromString;
  DOMParser.prototype.parseFromString = function (s, t) { const a = P(); const d = op.call(this, s, t); push({ t: 'parse', start: a, end: P(), bytes: s.length }); return d; };
  if (window.GM) {
    const g = window.GM, os = g.setValue, og = g.getValue;
    g.setValue = async (k, v) => { const a = P(); await os(k, v); push({ t: 'gm', op: 'set', k, bytes: String(v).length, start: a, end: P() }); };
    g.getValue = async (k, d) => { const a = P(); const v = await og(k, d); push({ t: 'gm', op: 'get', k, start: a, end: P() }); return v; };
  }
  window.addEventListener('pagehide', () => { try { sessionStorage.setItem('__perf_' + pageId, JSON.stringify(buf)); } catch {} });
  window.addEventListener('load', () => { const n = performance.getEntriesByType('navigation')[0]; push({ t: 'nav', dcl: n ? n.domContentLoadedEventEnd : -1, load: n ? n.loadEventStart : -1, type: n ? n.type : '' }); });
  window.__perfDump = () => { const all = [...buf]; for (let i = 0; i < sessionStorage.length; i++) { const k = sessionStorage.key(i); if (k && k.startsWith('__perf_')) all.push(...JSON.parse(sessionStorage.getItem(k) || '[]')); } return all; };
})();`;

// ------------------------------------------------------------------ 集計
interface Stat { n: number; mean: number; median: number; p95: number; max: number }
function stat(xs: number[]): Stat {
  const v = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (v.length === 0) return { n: 0, mean: NaN, median: NaN, p95: NaN, max: NaN };
  const q = (p: number) => v[Math.min(v.length - 1, Math.max(0, Math.ceil(p * v.length) - 1))] as number;
  return { n: v.length, mean: v.reduce((s, x) => s + x, 0) / v.length, median: q(0.5), p95: q(0.95), max: v[v.length - 1] as number };
}
const fmt = (s: Stat) => (s.n === 0 ? '| - | - | - | - | 0 |' : `| ${s.mean.toFixed(1)} | ${s.median.toFixed(1)} | ${s.p95.toFixed(1)} | ${s.max.toFixed(1)} | ${s.n} |`);

type Rec = { t: string; k?: string; op?: string; start: number; headers?: number; bodyStart?: number; bodyEnd?: number; parseEnd?: number; end?: number; bytes?: number; status?: number; error?: string; page: string; origin: number; path: string; dcl?: number; type?: string };

test('v1.4.9 高速モードの処理別の所要時間(模擬環境)', async () => {
  test.setTimeout(1_800_000);
  const out: Record<string, unknown> = { env: { platform: platform(), release: release(), cpu: cpus()[0]?.model, runs: N, note: 'Chromium(iPhone 相当の画面・UA)。iPhone Safari・4G回線ではない。お店の応答時間は実機ログから抽選した遅延で模擬(本文の転送時間は含まない)' } };
  const m: Record<string, number[]> = {};
  const add = (k: string, v: number | undefined) => {
    if (v === undefined || !Number.isFinite(v)) return;
    (m[k] ??= []).push(v);
  };

  // ============================================================== (A) 実ビルドでの通し計測
  const browser = await launchIsolated();
  const seedLogs = Array.from({ length: 280 }, (_, i) => createEntry(Date.now() - (300 - i) * 60_000, { product: 'トースト', event: `読み取り: ページ=listing / 商品リンク=5件 / ・Mellojoy - ムースクリーム-クリスマスジンジャーブレッドシリーズ【Z0 / キーワード一致=0件 / 自動購入=ON ${i}`, state: 'diag' }));
  const runs: unknown[] = [];
  const escaped: string[] = [];
  const blockedAll: string[] = [];
  for (let run = 0; run < N; run++) {
    const store = { data: new Map<string, string>() };
    const seed: Record<string, unknown> = {
      'ui-prefs': { expanded: true, tutorialDone: true },
      schema: 1,
      settings: { saleTime: '00:00', days: [0, 1, 2, 3, 4, 5, 6], leadMinutes: 5, notifyLead: false, notifyStock: true, soundEnabled: false, autoPurchase: true },
      product: { id: 'p1', name: 'トースト', url: COLL, quantity: 2, maxPrice: 5000, enabled: true, titleKeyword: 'トースト', optionKeywords: [] },
      logs: seedLogs,
    };
    for (const [k, v] of Object.entries(seed)) store.data.set(`stock-assist:${k}`, JSON.stringify(v));
    const context = await browser.newContext({ ...IPHONE });
    let appearAt = Number.POSITIVE_INFINITY;
    let navReqAt = NaN;
    const served: { k: string; at: number; appeared: boolean }[] = [];
    // 本物のお店・外部へは、一切つながないようにする: 偽のお店で扱わない要求は、すべて止める。
    // (試しの実行で、302 の転送先の要求が差し替えられずに本物のお店へ届いたため。302 は使わない)
    const blocked: string[] = [];
    await context.route('**/*', (route) => {
      blocked.push(route.request().url());
      return route.abort('blockedbyclient');
    });
    context.on('request', (req) => {
      if (req.redirectedFrom()) escaped.push(req.url()); // 転送の追跡(使っていないはず)
    });
    await context.route(`${ORIGIN}/**`, async (route) => {
      const u = new URL(route.request().url());
      const at = Date.now();
      const appeared = at >= appearAt;
      if (u.pathname === '/cart.js') {
        await sleep(400);
        return route.fulfill({ status: 200, contentType: 'application/json', body: '{"items":[]}' });
      }
      if (u.pathname.endsWith('/products.json')) {
        served.push({ k: 'json', at, appeared });
        await sleep(pick(JSON_LAT));
        return route.fulfill({ status: 200, contentType: 'application/json', body: productsJson(appeared) });
      }
      const pj = /^\/products\/([^/]+)\.js$/.exec(u.pathname);
      if (pj) {
        await sleep(pick(PJS_LAT));
        return appeared ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ variants: variantsOf(70009, true) }) }) : route.fulfill({ status: 404, body: '' });
      }
      if (/^\/cart\/\d+:\d+$/.test(u.pathname)) {
        // 本物のお店はここで 302 でチェックアウトへ転送する。転送は使わず、ページ内で移す(上の理由)
        navReqAt = at;
        await sleep(300);
        return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: `<!doctype html><meta charset="utf-8"><script>location.replace('/checkouts/cn/bench/ja-jp')</script>` });
      }
      if (u.pathname.startsWith('/checkouts/')) {
        await sleep(300);
        return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: checkoutHtml });
      }
      if (u.pathname.startsWith('/collections/')) {
        served.push({ k: 'html', at, appeared });
        await sleep(pick(HTML_LAT));
        return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: listingHtml(appeared) });
      }
      return route.fulfill({ status: 404, body: '' });
    });
    await installUserscript(context, APP, store, { noAudio: true, extraInit: INSTRUMENT });
    const page = await context.newPage();
    await page.goto(COLL);
    await page.waitForFunction(() => !!(window as unknown as { __stockAssist?: unknown }).__stockAssist);
    await page.waitForTimeout(300);
    const clickAt = Date.now();
    appearAt = clickAt + 1500 + Math.random() * 2000;
    await tid(page, 'start').click();
    const logs = () => JSON.parse(store.data.get('stock-assist:logs') ?? '[]') as { ts: string; event: string }[];
    const deadline = Date.now() + 25_000;
    while (Date.now() < deadline && !logs().some((l) => l.event.startsWith('チェックアウト画面に到達'))) await sleep(100);
    await page.waitForTimeout(400);
    if (process.env['PERF_DEBUG']) console.log('URL', page.url(), logs().slice(-15).map((l) => `${l.ts} ${l.event}`).join('\n'));
    const recs =(await page.evaluate(() => (window as unknown as { __perfDump: () => unknown[] }).__perfDump())) as Rec[];
    const runState = JSON.parse(store.data.get('stock-assist:run') ?? '{}') as { lastSaleAt?: number };
    await context.close();
    blockedAll.push(...blocked);
    if (escaped.length > 0) throw new Error(`転送の要求が発生しました(本物へ届くおそれ): ${escaped.join(', ')}`);

    const L = logs();
    const tsOf = (prefix: string) => {
      const e = L.find((l) => l.event.startsWith(prefix));
      return e ? Date.parse(e.ts) : NaN;
    };
    const wall = (r: Rec, p: number | undefined) => (p === undefined ? NaN : r.origin + p);
    const listPage = recs.filter((r) => r.path.startsWith('/collections/'));
    const fetches = listPage.filter((r) => r.t === 'fetch' && (r.k === 'html' || r.k === 'json') && r.start >= 0).sort((a, b) => a.start - b.start);
    const parses = listPage.filter((r) => r.t === 'parse').sort((a, b) => a.start - b.start);
    const lastSale = runState.lastSaleAt ?? NaN;
    const fastLog = tsOf('高速モード開始');
    const firstFetch = fetches.find((f) => wall(f, f.start) >= lastSale - 5);
    add('起動: 開始ボタン → 販売開始の記録', lastSale - clickAt);
    add('起動: 販売開始の記録 → 高速モード開始(ログ)', fastLog - lastSale);
    add('起動: 販売開始の記録 → 最初の通信の開始', firstFetch ? wall(firstFetch, firstFetch.start) - lastSale : NaN);

    // 確認(ポーリング)ごとに、HTML と JSON の組を作る(同時に出した2本)
    const polls: { html?: Rec; json?: Rec; htmlParse?: Rec }[] = [];
    for (const f of fetches) {
      if (wall(f, f.start) < lastSale - 5) continue; // 販売開始の前の通信(カートの確認など)は除く
      const last = polls[polls.length - 1];
      const key = f.k as 'html' | 'json';
      if (last && !last[key] && Math.abs(((last.html ?? last.json) as Rec).start - f.start) < 15) last[key] = f;
      else polls.push({ [key]: f });
    }
    for (const p of polls) {
      if (p.html?.bodyEnd !== undefined) p.htmlParse = parses.find((x) => x.start >= (p.html as Rec).bodyEnd! - 1 && x.start - (p.html as Rec).bodyEnd! < 200);
      const h = p.html, j = p.json;
      if (h && !h.error) {
        add('HTML: 応答(要求の開始→応答)', (h.headers ?? NaN) - h.start);
        add('HTML: 本文の読み取り', (h.bodyEnd ?? NaN) - (h.bodyStart ?? NaN));
        add('HTML: 解析(DOMParser)', p.htmlParse ? (p.htmlParse.end ?? NaN) - p.htmlParse.start : NaN);
        add('HTML: 応答の受け取り→解析完了', p.htmlParse ? (p.htmlParse.end ?? NaN) - (h.headers ?? NaN) : NaN);
      }
      if (j && !j.error) {
        add('JSON: 応答(要求の開始→応答)', (j.headers ?? NaN) - j.start);
        add('JSON: 本文の読み取り', (j.bodyEnd ?? NaN) - (j.bodyStart ?? NaN));
        add('JSON: 解析(JSON.parse)', (j.parseEnd ?? NaN) - (j.bodyEnd ?? NaN));
        add('JSON: 応答の受け取り→解析完了', (j.parseEnd ?? NaN) - (j.headers ?? NaN));
      }
      if (h && j && p.htmlParse && j.parseEnd !== undefined) {
        const hd = p.htmlParse.end as number, jd = j.parseEnd;
        add('並列: 2本のうち先に終わった方が、遅い方を待った時間', Math.abs(hd - jd));
        add('並列: JSONが終わってからHTMLを待った時間', Math.max(0, hd - jd));
      }
    }
    // 検出した確認と、チェックアウトへの移動
    const decideLog = tsOf('高速: チェックアウトを直接開く(');
    const arriveLog = tsOf('チェックアウト画面に到達');
    const ck = recs.find((r) => r.t === 'nav' && r.path.startsWith('/checkouts/'));
    // 移動の開始 = カートのリンクの要求がお店(偽)に届いた時刻。チェックアウトの timeOrigin は、中継(location.replace)の2段目の開始なので使わない
    const navStart = navReqAt;
    const hop2 = ck ? ck.origin : NaN;
    const firstAppeared = served.filter((s) => s.appeared).sort((a, b) => a.at - b.at)[0];
    // 検出した確認 = 最後の確認(この確認で見つけて移動した)
    const dp = polls[polls.length - 1];
    if (dp?.json?.parseEnd !== undefined && dp.htmlParse) {
      const done = Math.max(wall(dp.json, dp.json.parseEnd), wall(dp.htmlParse, dp.htmlParse.end));
      add('検出: 両方の応答がそろう → 移動の開始(判定・状態保存・ログを含む)', navStart - done);
      add('検出: JSONの解析完了 → 移動の開始', navStart - wall(dp.json, dp.json.parseEnd));
    }
    add('検出: 中継の2段目の開始 → チェックアウトのDOMContentLoaded', ck && ck.dcl !== undefined && ck.dcl >= 0 ? ck.dcl : NaN);
    add('参考: 移動の開始 → 中継の2段目の開始(模擬の中継の分)', hop2 - navStart);
    add('検出: 判定のログ → 移動の開始', navStart - decideLog);
    add('通し: 商品が出た時刻 → 移動の開始', firstAppeared ? navStart - appearAt : NaN);
    add('通し: 商品が出た時刻 → チェックアウト到達(ログ)', arriveLog - appearAt);
    add('通し: 販売開始 → チェックアウト到達(ログ)', arriveLog - lastSale);
    for (const g of recs.filter((r) => r.t === 'gm')) {
      const k = (g.k ?? '').replace('stock-assist:', '');
      if (g.op === 'set') add(`GM保存: ${k === 'logs' ? 'ログ(logs)' : k === 'flow' ? 'フロー(flow)' : k === 'run' ? '実行状態(run)' : 'その他'}`, (g.end ?? NaN) - g.start);
      if (g.op === 'set' && k === 'logs') add('GM保存: ログの大きさ(文字数)', g.bytes);
    }
    // 確認の間隔(次の確認の開始 − 前の確認の開始)
    for (let i = 1; i < polls.length; i++) {
      const a = (polls[i - 1]!.html ?? polls[i - 1]!.json) as Rec, b = (polls[i]!.html ?? polls[i]!.json) as Rec;
      add('確認の間隔(開始→次の開始)', b.start - a.start);
    }
    runs.push({ run, polls: polls.length, appearAfterClick: appearAt - clickAt, arrived: Number.isFinite(arriveLog), decideAfterAppear: decideLog - appearAt });
  }
  await browser.close();
  out['runsA'] = runs;
  out['blockedRequests'] = { count: blockedAll.length, sample: [...new Set(blockedAll)].slice(0, 20) };

  // ============================================================== (B) 判定処理の単体計測(同じ Chromium で)
  const entry = resolve(process.cwd(), 'test-results/perf-entry.ts');
  mkdirSync('test-results', { recursive: true });
  writeFileSync(
    entry,
    `import { MellojoyAdapter } from '../src/adapters/mellojoy';\nimport { normText, parseKeywordLines } from '../src/core/text';\nimport { parseVariants, pickVariant } from '../src/content/fastpath';\n(window as any).__bench = { MellojoyAdapter, normText, parseKeywordLines, parseVariants, pickVariant };\n`,
  );
  const bundle = await build({ entryPoints: [entry], bundle: true, format: 'iife', write: false, platform: 'browser', target: 'es2020' });
  const b2 = await launchIsolated();
  const ctx2 = await b2.newContext({ ...IPHONE });
  const pg = await ctx2.newPage();
  await pg.setContent('<html><body></body></html>');
  await pg.addScriptTag({ content: bundle.outputFiles[0]!.text });
  const micro = (await pg.evaluate(
    ({ html, json, coll }) => {
      const B = (window as any).__bench;
      const url = new URL(coll);
      const kws = B.parseKeywordLines('トースト').map(B.normText).filter(Boolean);
      const R: Record<string, number[]> = { parse: [], links: [], match: [], jparse: [], jmatch: [], pick: [], total: [] };
      const P = () => performance.now();
      for (let i = 0; i < 200; i++) {
        const t0 = P();
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const t1 = P();
        const snap = B.MellojoyAdapter.parse(doc, url);
        const t2 = P();
        // fastpath.ts の findPaths と同じ一致の処理
        const paths: string[] = [];
        for (const k of kws) for (const l of snap.links ?? []) if (B.normText(l.text).includes(k)) { const p = new URL(l.href).pathname; if (!paths.includes(p)) paths.push(p); }
        const t3 = P();
        const body = JSON.parse(json);
        const t4 = P();
        // fastpath.ts の findFromJson と同じ一致の処理
        const hits: unknown[] = [];
        for (const k of kws) for (const p of body.products) { if (!B.normText(p.title).includes(k)) continue; const vs = p.variants; const ok = Array.isArray(vs) && vs.every((v: any) => typeof v.available === 'boolean'); hits.push({ path: new URL('/products/' + p.handle, url.origin).pathname, variants: ok ? B.parseVariants(p) : null }); }
        const t5 = P();
        const v = B.pickVariant((hits[0] as any).variants, [], null);
        const t6 = P();
        if (!v || paths.length !== 1) throw new Error('bench mismatch');
        R.parse!.push(t1 - t0); R.links!.push(t2 - t1); R.match!.push(t3 - t2); R.jparse!.push(t4 - t3); R.jmatch!.push(t5 - t4); R.pick!.push(t6 - t5); R.total!.push(t6 - t0);
      }
      return R;
    },
    { html: listingHtml(true), json: productsJson(true), coll: COLL },
  )) as Record<string, number[]>;
  await b2.close();
  const microLabels: Record<string, string> = {
    parse: '判定(単体): HTML解析 DOMParser(約300KB)',
    links: '判定(単体): 一覧の読み取り(商品リンクの抽出)',
    match: '判定(単体): 商品名の一致(一覧ページ)',
    jparse: '判定(単体): JSON.parse(データ版)',
    jmatch: '判定(単体): 商品名の一致+種類の読み取り(データ版)',
    pick: '判定(単体): 種類の選択(pickVariant)',
    total: '判定(単体): 上の合計',
  };
  for (const [k, xs] of Object.entries(micro)) for (const x of xs) add(microLabels[k]!, x);

  // ============================================================== (C) 状態・ログの保存(Service の順番待ち)
  const queue: Record<string, unknown> = {};
  for (const gmMs of [1, 5, 20]) {
    for (const logCount of [280, 1000]) {
      const samples: Record<string, number[]> = { addLogCpu: [], logOnly: [], ctxWait: [], markAttempt: [], decideToNav: [] };
      for (let it = 0; it < 10; it++) {
        const mem = new Map<string, string>();
        const kv: Kv = {
          kind: 'memory',
          get: async <T,>(k: string, d: T) => (mem.has(k) ? (JSON.parse(mem.get(k) as string) as T) : d),
          set: async (k: string, v: unknown) => {
            const s = JSON.stringify(v);
            await sleep(gmMs); // GM.setValue の往復(端末での実際の値は未計測)
            mem.set(k, s);
          },
          del: async (k: string) => void mem.delete(k),
        } as unknown as Kv;
        const env = makeEnv();
        env.clock.t = Date.now();
        const st = new Store(kvArea(kv));
        const svc = new Service(st, env);
        await st.setProduct({ ...LIVE_PRODUCT, url: COLL, titleKeyword: 'トースト', maxPrice: null });
        await st.setSettings({ saleTime: '00:00', days: [0, 1, 2, 3, 4, 5, 6], leadMinutes: 5, notifyLead: false, notifyStock: true, soundEnabled: false, autoPurchase: true });
        await svc.handle({ t: 'start', mode: 'live' });
        // 既存のログを、保存の遅延なしで直接入れておく(1行ずつ保存すると、準備だけで時間がかかるため)
        mem.set('logs', JSON.stringify(Array.from({ length: logCount }, (_, i) => createEntry(Date.now(), { product: 'p', event: `読み取り: ページ=listing / 商品リンク=5件 / ・Mellojoy - ムースクリーム ${i}`, state: 'diag' }))));
        const ctxWait = async () => {
          const a = performance.now();
          await svc.handle({ t: 'ctx' });
          return performance.now() - a;
        };
        // ログ1行の保存(順番待ちなし)
        const a0 = performance.now();
        await svc.handle({ t: 'flow', patch: {}, log: { product: 'p', event: 'x', state: 'diag' } });
        samples.logOnly!.push(performance.now() - a0);
        // 高速モードで見つけた瞬間と同じ順番: 記録(待たない)×3 → 最新状態の確認(待つ)→ 記録の保存(待つ)→ 記録(待たない)×2 → 状態の保存(待つ)
        const t0 = performance.now();
        const fire = (e: string) => void svc.handle({ t: 'flow', patch: {}, log: { product: 'p', event: e, state: 'diag' } });
        fire('一覧(データ版) HTTP 200・一致1件');
        fire('見つけた入口: データ版');
        fire('在庫(データ版) HTTP 200・選ぶ種類');
        samples.ctxWait!.push(await ctxWait());
        const m0 = performance.now();
        await svc.handle({ t: 'flow', patch: { cartAttempted: true }, status: 'in_stock', log: { product: 'p', event: '高速: チェックアウトを直接開く', state: 'in_stock' } });
        samples.markAttempt!.push(performance.now() - m0);
        fire('チェックアウトを直接開く: 種類ID');
        fire('高速 まとめ(direct)');
        await svc.handle({ t: 'flow', patch: { step: 'carted', detectedAt: Date.now(), timestamps: { T1: Date.now() } }, status: 'in_stock', log: { product: 'p', event: '高速: チェックアウトを直接開く(…)', state: 'in_stock' } });
        samples.decideToNav!.push(performance.now() - t0);
        // ログ1行を追加する処理の CPU 時間(保存の遅延を除いた分)
        const kvFast: Kv = { kind: 'memory', get: kv.get, set: async (k: string, v: unknown) => void mem.set(k, JSON.stringify(v)), del: kv.del } as unknown as Kv;
        const st2 = new Store(kvArea(kvFast));
        await st2.getLogs();
        const c0 = performance.now();
        await st2.addLog({ product: 'p', event: 'cpu', state: 'diag' }, Date.now());
        samples.addLogCpu!.push(performance.now() - c0);
      }
      queue[`GM ${gmMs}ms / ログ${logCount}行`] = Object.fromEntries(Object.entries(samples).map(([k, v]) => [k, stat(v)]));
      for (const [k, v] of Object.entries(samples)) {
        const label = { addLogCpu: 'ログ1行の追加のCPU時間(複製+文字列化)', logOnly: 'ログ1行の保存(順番待ちなし)', ctxWait: '見つけた瞬間: 最新状態の確認の待ち(先に出た記録3行の後ろ)', markAttempt: '見つけた瞬間: 二重実行防止の記録の保存', decideToNav: '見つけた瞬間: 判定→移動の直前までの保存の合計' }[k];
        for (const x of v) add(`保存(C) GM${gmMs}ms・ログ${logCount}行: ${label}`, x);
      }
    }
  }
  out['queue'] = queue;

  // ============================================================== 出力
  const table = Object.entries(m).map(([k, v]) => ({ k, s: stat(v) }));
  out['stats'] = Object.fromEntries(table.map(({ k, s }) => [k, s]));
  out['raw'] = m;
  writeFileSync('test-results/fastpath-perf.json', JSON.stringify(out, null, 2));
  const md = ['| 処理 | 平均 | 中央値 | 95% | 最大 | 件数 |', '|---|---|---|---|---|---|', ...table.map(({ k, s }) => `| ${k} ${fmt(s)}`)].join('\n');
  writeFileSync('test-results/fastpath-perf.md', md);
  console.log(md);
});
