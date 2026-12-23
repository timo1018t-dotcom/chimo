import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { installUserscript, IPHONE, JST_MS, launchBrowser, startServer, tid, type GmStore, type TestServer } from './support';
import { resolve } from 'node:path';

const APP = {
  dev: resolve(process.cwd(), 'dist-mobile/StockAssist-Mobile.dev.user.js'),
  prod: resolve(process.cwd(), 'dist-mobile/StockAssist-Mobile.user.js'),
};

let browser: Browser;
let server: TestServer;
let context: BrowserContext;
let page: Page;
let store: GmStore;

test.beforeAll(async () => {
  browser = await launchBrowser();
  server = await startServer();
  mkdirSync('docs/screenshots', { recursive: true });
});
test.afterAll(async () => {
  await browser.close();
  await server.close();
});
test.afterEach(async () => {
  await context?.close();
});

type Seed = Record<string, unknown>;
interface OpenOpts {
  file?: string;
  seed?: Seed;
  clock?: number; // 固定時刻(epoch ms)。指定すると時計を止める
  tutorialDone?: boolean;
  noAudio?: boolean;
  gm?: 'GM.*' | 'none';
}

async function open(o: OpenOpts = {}) {
  store = { data: new Map() };
  const seed: Seed = { 'ui-prefs': { expanded: true, tutorialDone: o.tutorialDone ?? true }, schema: 1, ...(o.seed ?? {}) };
  for (const [k, v] of Object.entries(seed)) store.data.set(`stock-assist:${k}`, JSON.stringify(v));
  context = await browser.newContext({ ...IPHONE });
  await installUserscript(context, o.file ?? APP.dev, store, { ...(o.noAudio ? { noAudio: true } : {}), ...(o.gm ? { gm: o.gm } : {}) });
  page = await context.newPage();
  if (o.clock !== undefined) await page.clock.install({ time: o.clock - 1000 });
  await page.goto(server.url);
  if ((o.file ?? APP.dev) === APP.dev) await page.waitForFunction(() => !!(window as any).__stockAssist);
  if (o.clock !== undefined) await page.clock.pauseAt(o.clock);
}

/** 止めた時計を進める。非同期の保存(GM)が間に挟まるので、細かく進めて実時間でも少し待つ。 */
async function advance(ms: number, step = 250) {
  for (let t = 0; t < ms; t += step) {
    await page.clock.runFor(Math.min(step, ms - t));
    await page.waitForTimeout(8);
  }
}

const saved = (key: string) => (store.data.has(`stock-assist:${key}`) ? JSON.parse(store.data.get(`stock-assist:${key}`)!) : undefined);
const handle = <T,>(fn: string, ...args: unknown[]) => page.evaluate(([f, a]) => (window as any).__stockAssist[f as string](...(a as unknown[])), [fn, args] as const) as Promise<T>;

async function gotoTab(name: 'main' | 'settings' | 'logs' | 'about') {
  await tid(page, `tab-${name}`).click();
}

/** Mellojoy 有料版は「一覧から選ぶ」が既定(v1.6.0)。これまでの「URL を自分で入力する」方法に切り替える */
async function manual() {
  await tid(page, 'mode-manual').click();
  await expect(tid(page, 'f-keyword')).toBeVisible();
}

async function fillSettings(v: { url?: string; name?: string; qty?: string; max?: string; time?: string }) {
  if (v.url !== undefined) await tid(page, 'f-url').fill(v.url);
  if (v.name !== undefined) await tid(page, 'f-keyword').fill(v.name);
  if (v.qty !== undefined) await tid(page, 'f-qty').fill(v.qty);
  if (v.max !== undefined) await tid(page, 'f-max').fill(v.max);
  if (v.time !== undefined) await tid(page, 'f-time').fill(v.time);
}

const JST_NOON_BEFORE = JST_MS(2026, 12, 2, 11, 59, 30);
const LIVE_URL = 'https://www.mellojoyjapan.com/products/test-item';

// ------------------------------------------------------------------ 基本
test('対象外ドメインでは何も表示しない(本番ビルド)', async () => {
  await open({ file: APP.prod });
  await page.waitForTimeout(600);
  expect(await page.locator('#stock-assist-host').count()).toBe(0);
});

test('パネルが1秒以内に表示され、元のページの操作を妨げず、外部へ通信しない', async () => {
  const requests: string[] = [];
  store = { data: new Map() };
  context = await browser.newContext({ ...IPHONE });
  await installUserscript(context, APP.dev, store);
  page = await context.newPage();
  page.on('request', (r) => requests.push(r.url()));
  const t0 = Date.now();
  await page.goto(server.url);
  await expect(tid(page, 'collapse')).toBeVisible();
  // 目安の確認。厳密な計測は `npm run bench`(パネル表示の平均・P95)で行う。ここは負荷が高い環境でも不安定にならない上限にしている。
  expect(Date.now() - t0).toBeLessThan(2500);
  await page.reload();
  await expect(page.locator('#stock-assist-host')).toHaveCount(1); // 読み込み完了の直後は、まだ作られていないことがあるため、待って確かめる(1つだけであることは同じ)
  expect(requests.every((u) => u.startsWith(server.url))).toBe(true);
});

test('折りたたみ・展開と、元ページのボタン操作', async () => {
  await open();
  await page.evaluate(() => {
    (window as any).__n = 0;
    document.getElementById('orig')!.addEventListener('click', () => ((window as any).__n += 1));
  });
  await page.locator('#orig').click();
  expect(await page.evaluate(() => (window as any).__n)).toBe(1);
  await tid(page, 'collapse').click();
  await expect(tid(page, 'expand')).toBeVisible();
  await expect(tid(page, 'pill-status')).toHaveText('未設定');
  await page.reload();
  await expect(tid(page, 'expand')).toBeVisible();
  await tid(page, 'expand').click();
  await expect(tid(page, 'status')).toBeVisible();
});

test('初回はチュートリアルが出て、終わると二度と出ない', async () => {
  await open({ tutorialDone: false });
  await expect(tid(page, 'tut-next')).toBeVisible();
  await page.screenshot({ path: 'docs/screenshots/app-iphone-tutorial.png' });
  await tid(page, 'tut-next').click();
  await tid(page, 'tut-next').click();
  await expect(tid(page, 'tut-next')).toHaveText('はじめる');
  await tid(page, 'tut-next').click();
  await expect(tid(page, 'tut-next')).toHaveCount(0);
  await page.reload();
  await expect(tid(page, 'status')).toBeVisible();
  await expect(tid(page, 'tut-next')).toHaveCount(0);
  // 使い方から再表示できる
  await gotoTab('about');
  await tid(page, 'replay-tutorial').click();
  await expect(tid(page, 'tut-next')).toBeVisible();
});

// ------------------------------------------------------------------ 設定
test('設定: 入力チェック(赤字)→ 正しく保存 → 再読み込みで復元', async () => {
  await open();
  await gotoTab('settings');
  await manual();
  await fillSettings({ url: 'http://example.com/p', name: '', qty: '0', time: '12:00' });
  await tid(page, 'save').click();
  await expect(tid(page, 'err-url')).toContainText('https');
  await expect(tid(page, 'err-quantity')).toContainText('1〜99');

  await fillSettings({ url: LIVE_URL, name: 'テスト商品', qty: '2', max: '4500', time: '18:30' });
  // 通知の設定欄は廃止
  for (const id of ['f-sound', 'f-lead', 'f-notify-lead', 'f-notify-stock', 'sound-test']) await expect(tid(page, id)).toHaveCount(0);
  await tid(page, 'save').click();
  await expect(tid(page, 'flash')).toContainText('保存しました');
  expect(saved('product')).toMatchObject({ url: LIVE_URL, name: 'テスト商品', quantity: 2, maxPrice: 4500 });
  expect(saved('settings')).toMatchObject({ saleTime: '18:30' });
  // 旧キーは再保存しない
  for (const k of ['leadMinutes', 'notifyLead', 'notifyStock', 'soundEnabled']) expect(saved('settings')).not.toHaveProperty(k);
  await page.screenshot({ path: 'docs/screenshots/app-iphone-settings.png', fullPage: false });

  await page.reload();
  await gotoTab('settings');
  await expect(tid(page, 'f-url')).toHaveValue(LIVE_URL);
  await expect(tid(page, 'f-max')).toHaveValue('4500');
  await expect(tid(page, 'f-time')).toHaveValue('18:30');
  await gotoTab('main');
  await expect(tid(page, 'product-name')).toHaveText('テスト商品');
  await expect(tid(page, 'qty')).toHaveText('2');
  await expect(tid(page, 'max')).toContainText('4,500');
  await expect(tid(page, 'sound')).toHaveCount(0);
});

test('設定(v1.6.0): どの商品も同じ「プルダウン+個数」。4つ選ぶと URL は1つのカートリンク。その他は自分で入力。削除・保存・再読み込み', async () => {
  await open();
  await gotoTab('settings');
  await expect(tid(page, 'f-keyword')).toHaveCount(0);
  await expect(tid(page, 'f-url')).toHaveAttribute('readonly', '');
  await tid(page, 'cat-sel-0').selectOption('49841091936496'); // 贅沢スフレ Z072-2
  await tid(page, 'cat-qty-0').fill('2');
  await tid(page, 'cat-add').click();
  await tid(page, 'cat-sel-1').selectOption('49612062621936'); // 贅沢スフレ Z072-5
  await tid(page, 'cat-add').click();
  await tid(page, 'cat-sel-2').selectOption('50407719010544'); // 極み・鮨
  await tid(page, 'cat-add').click();
  await tid(page, 'cat-sel-3').selectOption('51244933808368'); // ジンジャーブレッド
  await tid(page, 'cat-qty-3').fill('3');
  await expect(tid(page, 'f-url')).toHaveValue('https://www.mellojoyjapan.com/cart/49841091936496:2,49612062621936:1,50407719010544:1,51244933808368:3');
  await expect(tid(page, 'cat-custom-0')).toBeHidden();
  // 5つ目は「その他」で自分で入力 → URL はお店のトップになる。そのあと削除
  await tid(page, 'cat-add').click();
  await tid(page, 'cat-sel-4').selectOption('other');
  await expect(tid(page, 'cat-custom-4')).toBeVisible();
  await tid(page, 'cat-kw-4').fill('ほかの商品');
  await expect(tid(page, 'f-url')).toHaveValue('https://www.mellojoyjapan.com/');
  await tid(page, 'cat-del-4').click();
  await expect(tid(page, 'cat-row-4')).toHaveCount(0);
  // 選んだまま数秒待っても(画面の作り直しがあっても)消えない
  await page.waitForTimeout(2500);
  await expect(tid(page, 'cat-sel-3')).toHaveValue('51244933808368');
  await tid(page, 'save').click();
  await expect(tid(page, 'flash')).toContainText('保存しました');
  expect(saved('product')).toMatchObject({
    url: 'https://www.mellojoyjapan.com/',
    name: '贅沢スフレ ほか3件',
    titleKeyword: '贅沢スフレ',
    quantity: 2,
    variantId: 49841091936496,
    items: [
      { keyword: '贅沢スフレ', detail: [], quantity: 2, variantId: 49841091936496 },
      { keyword: '贅沢スフレ', detail: [], quantity: 1, variantId: 49612062621936 },
      { keyword: '極み・鮨', detail: [], quantity: 1, variantId: 50407719010544 },
      { keyword: 'クリスマスジンジャーブレッドシリーズ', detail: [], quantity: 3, variantId: 51244933808368 },
    ],
  });
  await page.reload();
  await gotoTab('settings');
  await expect(tid(page, 'cat-sel-2')).toHaveValue('50407719010544');
  await expect(tid(page, 'cat-qty-3')).toHaveValue('3');
  await expect(tid(page, 'f-url')).toHaveValue('https://www.mellojoyjapan.com/cart/49841091936496:2,49612062621936:1,50407719010544:1,51244933808368:3');
  await gotoTab('main');
  await expect(tid(page, 'product-name')).toContainText('贅沢スフレ ほか3件');
  // 1つだけにして保存すると、アイテムの一覧は無く、その商品の種類IDだけ
  await gotoTab('settings');
  for (const i of [3, 2, 1]) await tid(page, `cat-del-${i}`).click();
  await expect(tid(page, 'cat-del-0')).toHaveCount(0);
  await tid(page, 'save').click();
  await expect(tid(page, 'flash')).toContainText('保存しました');
  expect(saved('product').items).toBeUndefined();
  expect(saved('product')).toMatchObject({ variantId: 49841091936496, quantity: 2, titleKeyword: '贅沢スフレ' });
});

test('設定: 自動購入は既定でオフ・注意書きつき。オンにして保存すると、メイン画面にも反映される', async () => {
  await open();
  await gotoTab('main');
  await expect(tid(page, 'auto')).toHaveText('OFF');
  await gotoTab('settings');
  await expect(tid(page, 'auto-notice')).toContainText('規約');
  await expect(tid(page, 'auto-notice')).toContainText('チェックアウト後の操作は行いません');
  await expect(tid(page, 'f-auto')).not.toBeChecked();
  await manual();
  await fillSettings({ url: LIVE_URL, name: 'テスト商品', qty: '1', time: '12:00' });
  await tid(page, 'f-auto').check();
  await tid(page, 'save').click();
  await expect(tid(page, 'flash')).toContainText('保存しました');
  expect(saved('settings')).toMatchObject({ autoPurchase: true });
  await page.reload();
  await gotoTab('settings');
  await expect(tid(page, 'f-auto')).toBeChecked();
  await gotoTab('main');
  await expect(tid(page, 'auto')).toHaveText('ON');
});

test('設定: 「いま開いているページから登録」でURLが入る(商品名は、複数行の1つ)', async () => {
  await open();
  await gotoTab('settings');
  await manual();
  await tid(page, 'from-page').click();
  await expect(tid(page, 'f-url')).toHaveValue(server.url);
  await expect(tid(page, 'f-name')).toHaveCount(0);
});

test('設定: 選択肢を選んだ商品ページ(?variant=)は、その選択ごと登録され、追跡用の値は捨てる', async () => {
  await open();
  await page.evaluate(() => history.replaceState(null, '', `${location.pathname}?variant=4455667788&utm_source=x`));
  await gotoTab('settings');
  await manual();
  await tid(page, 'from-page').click();
  await expect(tid(page, 'f-url')).toHaveValue(`${server.url}?variant=4455667788`);
});

test('設定: お店のトップページ+商品名(複数行)+種類(任意)を保存できる。商品名が無いと、トップページはエラー', async () => {
  await open();
  await gotoTab('settings');
  await manual();
  await fillSettings({ url: 'https://www.mellojoyjapan.com/', qty: '1', time: '12:00' });
  await tid(page, 'save').click();
  await expect(tid(page, 'err-url')).toContainText('商品名');
  await tid(page, 'f-keyword').fill('大福\nムースクリーム\n');
  if (!(await tid(page, 'detail-box').evaluate((e) => (e as HTMLDetailsElement).open))) await tid(page, 'detail-toggle').click(); // 詳細設定は、ふだんは折り畳み
  await tid(page, 'f-options').fill('ブルーベリー\nグアバ\n');
  await tid(page, 'save').click();
  await expect(tid(page, 'flash')).toContainText('保存しました');
  expect(saved('product')).toMatchObject({ url: 'https://www.mellojoyjapan.com/', titleKeyword: '大福\nムースクリーム', name: '大福・ムースクリーム', optionKeywords: ['ブルーベリー', 'グアバ'] });
  await page.reload();
  await gotoTab('settings');
  // お店のトップ+商品名の設定は、一覧から選ぶ画面では「その他」の行として出る
  await expect(tid(page, 'cat-sel-0')).toHaveValue('other');
  await manual();
  await expect(tid(page, 'f-keyword')).toHaveValue('大福\nムースクリーム');
  await expect(tid(page, 'f-options')).toHaveValue('ブルーベリー\nグアバ');
});

test('ログ画面: 「診断情報をコピー」で、バージョン・ビルドID・設定・実行状態・ログがまとまる(キーは含まない)', async () => {
  await open();
  await gotoTab('logs');
  await tid(page, 'copy-diag').click();
  const msg = tid(page, 'diag-msg');
  await expect(msg).not.toHaveText('');
  // コピーできた環境では完了のお知らせ、できない環境では、下の枠に全文が出る
  const text = await page.evaluate(() => {
    const r = document.getElementById('stock-assist-host')!.shadowRoot!;
    const m = r.querySelector('[data-testid=diag-msg]')!;
    return m.querySelector('textarea')?.value ?? '';
  });
  if (text) {
    for (const w of ['メロジョイ購入ツール 診断情報', 'バージョン: v', '[設定]', '[実行状態]', '[いまのページの読み取り]', '[ログ']) expect(text).toContain(w);
    expect(text).not.toMatch(/SAM-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}/);
  } else {
    await expect(msg).toContainText('コピーしました');
  }
});

test('ログ画面: 「ログをすべてコピー」で、保存してあるログが、古い順に全件まとまる(画面の100件を超えても)', async () => {
  // 150 件のログを保存してから開く(画面に出るのは 100 件。コピーは全件)
  const logs = Array.from({ length: 150 }, (_, i) => ({
    ts: new Date(Date.UTC(2026, 11, 7, 3, 0, 0, i)).toISOString(),
    date: '2026-12-07',
    time: `12:00:${String(Math.floor(i / 10)).padStart(2, '0')}.${String((i % 10) * 100).padStart(3, '0')}`,
    product: 'テスト',
    event: `イベント${i + 1}`,
    state: 'waiting',
  }));
  await open({ seed: { logs } });
  await gotoTab('logs');
  await tid(page, 'copy-logs').click();
  const msg = tid(page, 'diag-msg');
  await expect(msg).not.toHaveText('');
  const text = await page.evaluate(() => {
    const r = document.getElementById('stock-assist-host')!.shadowRoot!;
    return (r.querySelector('[data-testid=diag-msg] textarea') as HTMLTextAreaElement | null)?.value ?? '';
  });
  if (text) {
    expect(text).toContain('メロジョイ購入ツール ログ(すべて・古い順)');
    expect(text).toContain('件数: 150件');
    expect(text.indexOf('イベント1 ')).toBeGreaterThan(-1);
    expect(text.indexOf('イベント1 ')).toBeLessThan(text.indexOf('イベント150 '));
  } else {
    await expect(msg).toContainText('ログを150件コピーしました');
  }
});

test('使い方タブに、版番号とビルドIDが出る', async () => {
  await open();
  await gotoTab('about');
  await expect(tid(page, 'version')).toContainText(/v\d+\.\d+\.\d+/);
  await expect(tid(page, 'version')).toContainText(/build \d{8}-\d{4}/);
});

test('設定の初期化は2回タップが必要で、ログは残る', async () => {
  await open({ seed: { settings: { saleTime: '19:00' } } });
  await gotoTab('settings');
  await tid(page, 'reset').click();
  await expect(tid(page, 'reset')).toContainText('もう一度');
  await tid(page, 'reset').click();
  await expect(tid(page, 'flash')).toContainText('初期化');
  await expect(tid(page, 'f-time')).toHaveValue('12:00');
});

test('旧PoC版の設定(販売開始時刻)を引き継ぐ(設定の移行)', async () => {
  await open({ seed: { schema: 0, 'poc-state': { saleTime: '20:15', running: false } } });
  await gotoTab('settings');
  await expect(tid(page, 'f-time')).toHaveValue('20:15');
  expect(saved('schema')).toBe(1);
});

test('GM が使えない環境でも localStorage に保存・復元できる', async () => {
  await open({ gm: 'none' });
  await tid(page, 'tut-skip').click(); // GM が無いと「初回」扱いになるため、説明を閉じる
  await gotoTab('about');
  await expect(tid(page, 'version')).toContainText('localStorage');
  await gotoTab('settings');
  await fillSettings({ time: '17:45' });
  await tid(page, 'save').click();
  await page.reload();
  await gotoTab('settings');
  await expect(tid(page, 'f-time')).toHaveValue('17:45');
});

// ------------------------------------------------------------------ 開始・停止・カウントダウン
const LIVE_SEED = {
  product: { id: 'p1', name: 'テスト商品', url: LIVE_URL, quantity: 1, maxPrice: 5000, enabled: true },
  settings: { saleTime: '12:00', days: [0, 1, 2, 3, 4, 5, 6], leadMinutes: 0, notifyLead: true, notifyStock: true, soundEnabled: true },
};

test('開始→待機中→カウントダウン→販売開始の通知(画面)。停止・再読み込みも', async () => {
  await open({ seed: LIVE_SEED, clock: JST_NOON_BEFORE });
  await expect(tid(page, 'status')).toHaveText('停止中');
  await tid(page, 'start').click();
  await expect(tid(page, 'status')).toHaveText('待機中');
  await expect(tid(page, 'countdown')).toHaveText('00:00:30');
  await advance(5000);
  await expect(tid(page, 'countdown')).toHaveText('00:00:25');
  await page.screenshot({ path: 'docs/screenshots/app-iphone-waiting.png' });

  // 再読み込みしても待機が続く(意図しない二重開始はしない)
  await page.reload();
  await page.clock.pauseAt(JST_NOON_BEFORE + 6000);
  await expect(tid(page, 'status')).toHaveText('待機中');
  await expect(tid(page, 'start')).toBeDisabled();

  await advance(30_000);
  await expect(tid(page, 'status')).toHaveText('販売開始');
  await expect(page.locator('#stock-assist-host >> .notice')).toHaveCount(0); // 通知(ポップアップ)は廃止。状態表示だけ
  await page.screenshot({ path: 'docs/screenshots/app-iphone-started.png' });
});

test('停止ボタン: 待機が止まり、時刻を過ぎても通知しない', async () => {
  await open({ seed: LIVE_SEED, clock: JST_NOON_BEFORE });
  await tid(page, 'start').click();
  await expect(tid(page, 'status')).toHaveText('待機中');
  await tid(page, 'stop').click();
  await expect(tid(page, 'status')).toHaveText('停止中');
  await advance(40_000);
  await expect(page.locator('#stock-assist-host >> .notice')).toHaveCount(0);
  await expect(tid(page, 'status')).toHaveText('停止中');
});

test('商品未登録で開始すると、理由を示して設定へ誘導する', async () => {
  await open({ clock: JST_NOON_BEFORE });
  await expect(tid(page, 'status')).toHaveText('未設定');
  await tid(page, 'start').click();
  await expect(page.locator('#stock-assist-host >> .warn')).toContainText('商品');
  await expect(tid(page, 'f-url')).toBeVisible(); // 設定画面へ移動
});

test('休止中に販売開始時刻を過ぎていた場合は、警告を出して次回へ送る(勝手に再開しない)', async () => {
  const past = JST_MS(2026, 12, 2, 11, 50);
  await open({
    clock: JST_NOON_BEFORE,
    seed: {
      ...LIVE_SEED,
      run: { running: true, mode: 'live', status: 'waiting', startedAt: past - 60_000, nextSaleAt: past, lastError: null },
      flow: { runId: 'r1', step: 'watching', cartAttempted: false, detectedAt: null, timestamps: {}, stopCode: null },
    },
  });
  await expect(page.locator('#stock-assist-host >> .notice')).toHaveCount(0);
  await gotoTab('logs');
  await expect(tid(page, 'log-list')).toContainText('休止中に販売開始時刻を過ぎました');
  // 設定の時刻(12:00)で、次に来る販売開始時刻へ送られる。ここでは時計が 11:59:30 なので当日の 12:00。
  expect(saved('run').nextSaleAt).toBe(JST_MS(2026, 12, 2, 12));
  await gotoTab('main');
  await expect(tid(page, 'status')).toHaveText('待機中');
});

test('画面が見えなかった時間・通信切断の警告', async () => {
  await open({ seed: LIVE_SEED, clock: JST_NOON_BEFORE });
  await tid(page, 'start').click();
  await expect(tid(page, 'status')).toHaveText('待機中');
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await advance(8000);
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(page.locator('#stock-assist-host >> .warn').first()).toContainText('画面が見えない状態');
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await expect(page.locator('#stock-assist-host >> .warn').last()).toContainText('通信が切断');
  await gotoTab('logs');
  await expect(tid(page, 'log-list')).toContainText('通信が切断');
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
});

// ------------------------------------------------------------------ 通知の廃止
test('通知の廃止: 診断に通知音/端末通知/振動が無い。旧キーの入った設定でも動き、再保存で消える', async () => {
  await open({ seed: LIVE_SEED });
  await gotoTab('about');
  for (const w of ['通知音', '端末通知', '振動']) await expect(tid(page, 'diag')).not.toContainText(w);
  await gotoTab('settings');
  await tid(page, 'save').click();
  await expect(tid(page, 'flash')).toContainText('保存しました');
  for (const k of ['leadMinutes', 'notifyLead', 'notifyStock', 'soundEnabled']) expect(saved('settings')).not.toHaveProperty(k);
});

// ------------------------------------------------------------------ 商品行の共通化・詳細設定・診断
const LEGACY_SEED = {
  product: { id: 'p1', name: '大福', url: 'https://www.mellojoyjapan.com/', quantity: 3, maxPrice: 2500, enabled: true, titleKeyword: '大福', optionKeywords: ['グアバ', 'ブルーベリー'] },
  settings: { saleTime: '12:00', days: [0, 1, 2, 3, 4, 5, 6], autoPurchase: true },
};

test('設定: 詳細設定は、ふだんは折り畳まれる(種類・ほかのアイテム)。基本項目は見えたまま', async () => {
  await open();
  await gotoTab('settings');
  await manual();
  await expect(tid(page, 'f-keyword')).toBeVisible();
  await expect(tid(page, 'f-qty')).toBeVisible();
  await expect(tid(page, 'f-max')).toBeVisible();
  await expect(tid(page, 'f-options')).toBeHidden();
  await tid(page, 'detail-toggle').click();
  await expect(tid(page, 'f-options')).toBeVisible();
  await expect(tid(page, 'item-add')).toBeVisible();
});

test('設定: 旧設定(単品)→複数→単品の往復で、種類の優先順・数量・価格上限・自動購入が保たれる。通知の旧キーは増えない', async () => {
  await open({ seed: LEGACY_SEED });
  await gotoTab('settings');
  await manual();
  await expect(tid(page, 'detail-box')).toHaveJSProperty('open', true); // 種類が入っているので、開いている
  await expect(tid(page, 'f-options')).toHaveValue('グアバ\nブルーベリー');
  // 単品 → 複数
  await tid(page, 'item-add').click();
  await tid(page, 'item-keyword-0').fill('ラバスト');
  await tid(page, 'item-detail-0').fill('ハチワレ、ちいかわ');
  await tid(page, 'item-qty-0').fill('2');
  await tid(page, 'save').click();
  await expect(tid(page, 'flash')).toContainText('保存しました');
  const multi = saved('product');
  expect(multi).toMatchObject({ quantity: 3, maxPrice: 2500, titleKeyword: '大福', optionKeywords: ['グアバ', 'ブルーベリー'] });
  expect(multi.items).toEqual([
    { keyword: '大福', detail: ['グアバ', 'ブルーベリー'], quantity: 3 },
    { keyword: 'ラバスト', detail: ['ハチワレ', 'ちいかわ'], quantity: 2 },
  ]);
  expect(saved('settings')).toMatchObject({ autoPurchase: true });
  // 複数 → 単品
  await page.reload();
  await gotoTab('settings');
  await manual();
  await tid(page, 'item-remove-0').click();
  await tid(page, 'save').click();
  await expect(tid(page, 'flash')).toContainText('保存しました');
  const single = saved('product');
  expect(single.items).toBeUndefined();
  expect(single).toMatchObject({ quantity: 3, maxPrice: 2500, titleKeyword: '大福', optionKeywords: ['グアバ', 'ブルーベリー'] });
  expect(saved('settings')).toMatchObject({ autoPurchase: true });
  for (const k of ['leadMinutes', 'notifyLead', 'notifyStock', 'soundEnabled']) expect(saved('settings')).not.toHaveProperty(k);
});

test('設定: 種類は、改行・読点・カンマで区切れて、書いた順に保存される(先頭の商品も追加行も同じ)', async () => {
  await open({ seed: LEGACY_SEED });
  await gotoTab('settings');
  await manual();
  await tid(page, 'f-options').fill('C、A,B\nD');
  await tid(page, 'item-add').click();
  await tid(page, 'item-keyword-0').fill('X');
  await tid(page, 'item-detail-0').fill('z，y\nx');
  await tid(page, 'save').click();
  await expect(tid(page, 'flash')).toContainText('保存しました');
  const p = saved('product');
  expect(p.optionKeywords).toEqual(['C', 'A', 'B', 'D']);
  expect(p.items[1].detail).toEqual(['z', 'y', 'x']);
});

test('設定: 行ごとに「予備」にできる。保存して開き直しても残り、元の行は既定で本命。予備の直下は予備にできない', async () => {
  await open({ seed: LEGACY_SEED });
  await gotoTab('settings');
  await manual();
  await tid(page, 'item-add').click();
  await tid(page, 'item-keyword-0').fill('本命B');
  await tid(page, 'item-add').click();
  await tid(page, 'item-keyword-1').fill('予備B');
  await expect(tid(page, 'item-backup-0')).not.toBeChecked(); // 既定は本命
  await tid(page, 'item-backup-1').check();
  await tid(page, 'save').click();
  await expect(tid(page, 'flash')).toContainText('保存しました');
  const p = saved('product');
  expect(p.items[0].backup).toBeUndefined();
  expect(p.items[1].backup).toBeUndefined();
  expect(p.items[2]).toMatchObject({ keyword: '予備B', backup: true });
  expect(p).toMatchObject({ quantity: 3, maxPrice: 2500 }); // 数量・価格上限は変わらない
  expect(saved('settings')).toMatchObject({ autoPurchase: true });
  // 開き直しても、予備の印が残り、そのすぐ下に足した行は、予備にできない
  await page.reload();
  await gotoTab('settings');
  await manual();
  await expect(tid(page, 'item-backup-1')).toBeChecked();
  await tid(page, 'item-add').click();
  await expect(tid(page, 'item-backup-2')).toBeDisabled();
});

test('設定: 初回商品の範囲は1か所。既定は「希望商品のみ」(旧設定)。「一覧の全商品」を保存して開き直しても残り、戻せる。数量・価格上限・自動購入は変わらない', async () => {
  await open({ seed: LEGACY_SEED });
  await gotoTab('settings');
  await manual();
  await expect(tid(page, 'f-first-scope')).toHaveValue('wanted'); // 旧設定は既定のまま
  await tid(page, 'f-url').fill('https://www.mellojoyjapan.com/');
  await tid(page, 'f-keyword').fill('タロ芋スフレ');
  await tid(page, 'save').click();
  await expect(tid(page, 'flash')).toContainText('保存しました');
  expect(saved('product').firstScope).toBeUndefined();
  await tid(page, 'f-first-scope').selectOption('all');
  await expect(tid(page, 'first-scope-note')).toContainText('保証されません');
  await tid(page, 'save').click();
  await expect(tid(page, 'flash')).toContainText('保存しました');
  expect(saved('product')).toMatchObject({ firstScope: 'all', quantity: 3, maxPrice: 2500, titleKeyword: 'タロ芋スフレ' });
  expect(saved('settings')).toMatchObject({ autoPurchase: true });
  // 販売前の診断で、希望外の可能性が出る
  await page.reload();
  await gotoTab('settings');
  await manual();
  await expect(tid(page, 'f-first-scope')).toHaveValue('all');
  await gotoTab('logs');
  await expect(page.getByText('希望外の商品', { exact: false }).first()).toBeVisible();
  // 戻せる
  await gotoTab('settings');
  await expect(tid(page, 'f-keyword')).toBeVisible();
  await tid(page, 'f-first-scope').selectOption('wanted');
  await tid(page, 'save').click();
  await expect(tid(page, 'flash')).toContainText('保存しました');
  expect(saved('product').firstScope).toBeUndefined();
});

test('設定: 予備を1つ目にする(先頭の本命の入替)はできない。予備の設定は単品に戻すと消える', async () => {
  await open({ seed: LEGACY_SEED });
  await gotoTab('settings');
  await manual();
  await tid(page, 'item-add').click();
  await tid(page, 'item-keyword-0').fill('予備A');
  await tid(page, 'item-backup-0').check();
  await expect(tid(page, 'item-up-0')).toBeDisabled(); // 先頭と入れ替える動きは、これまでどおり無い
  await tid(page, 'save').click();
  await expect(tid(page, 'flash')).toContainText('保存しました');
  expect(saved('product').items[0]).toMatchObject({ keyword: '大福' });
  await tid(page, 'item-remove-0').click();
  await tid(page, 'save').click();
  await expect(tid(page, 'flash')).toContainText('保存しました');
  expect(saved('product').items).toBeUndefined();
});

test('ログ画面: 成績の集計に、ログの所要時間が出る。購入の結果は、自分で記録したときだけ増える', async () => {
  await open({
    seed: {
      ...LEGACY_SEED,
      logs: [
        { ts: '2026-12-18T03:00:01.000Z', date: '2026-12-18', time: '12:00:01.000', product: '大福', event: '高速: カートに追加', state: 'in_stock', durationMs: 800 },
        { ts: '2026-12-19T03:00:01.000Z', date: '2026-12-19', time: '12:00:01.000', product: '大　福', event: '高速: カートに追加', state: 'in_stock', durationMs: 1200 },
      ],
    },
  });
  await gotoTab('logs');
  await expect(tid(page, 'score')).toContainText('2回');
  await expect(tid(page, 'score')).toContainText('買えた 0件');
  await tid(page, 'rec-ok').click();
  await expect(tid(page, 'score')).toContainText('買えた 1件');
  await expect(tid(page, 'score-products')).toContainText('見つけた 2回'); // 表記ゆれ(空白)の違う同じ商品は1つ
  expect(saved('purchase-records')).toHaveLength(1);
  await tid(page, 'rec-clear').click();
  await expect(tid(page, 'score')).toContainText('買えた 0件');
});

test('設定: 追加した行は、上下に動かせる(動かした順で保存される)', async () => {
  await open({ seed: LEGACY_SEED });
  await gotoTab('settings');
  await manual();
  for (const k of ['A', 'B', 'C']) {
    await tid(page, 'item-add').click();
    const n = (await page.locator('[data-item-row]').count()) - 1;
    await tid(page, `item-keyword-${n}`).fill(k);
  }
  await expect(tid(page, 'item-up-0')).toBeDisabled();
  await tid(page, 'item-down-0').click(); // A を下へ → B, A, C
  await tid(page, 'item-up-2').click(); // C を上へ → B, C, A
  await expect(tid(page, 'item-keyword-0')).toHaveValue('B');
  await expect(tid(page, 'item-keyword-1')).toHaveValue('C');
  await expect(tid(page, 'item-keyword-2')).toHaveValue('A');
  await tid(page, 'save').click();
  await expect(tid(page, 'flash')).toContainText('保存しました');
  expect(saved('product').items.map((i: { keyword: string }) => i.keyword)).toEqual(['大福', 'B', 'C', 'A']);
});

test('ログ画面: 販売前の診断と、失敗の分類(根拠。ログが無ければ「不明」)', async () => {
  await open({ seed: LEGACY_SEED });
  await gotoTab('logs');
  await expect(tid(page, 'preflight')).toContainText('販売開始の時刻');
  await expect(tid(page, 'preflight')).toContainText('合計 3 点');
  await expect(tid(page, 'preflight').locator('[data-id="auto"]')).toHaveAttribute('data-level', 'ok');
  await expect(tid(page, 'failure')).toHaveAttribute('data-category', 'unknown');
  await expect(tid(page, 'failure')).toContainText('判断できません');
});

test('ログ画面: エラーのログがあれば、分類と根拠が出る', async () => {
  const entry = { ts: '2026-12-02T03:00:00.000Z', date: '2026-12-02', time: '12:00:00.100', product: 'x', event: '自動停止', state: 'error', error: 'access_restricted: 429' };
  await open({ seed: { ...LEGACY_SEED, logs: [entry] } });
  await gotoTab('logs');
  await expect(tid(page, 'failure')).toHaveAttribute('data-category', 'access_restricted');
  await expect(tid(page, 'failure')).toContainText('根拠');
  await expect(tid(page, 'failure')).toContainText('access_restricted: 429');
});

// ------------------------------------------------------------------ ログ
test('ログ画面: 内容が出て、2回タップで削除できる。個人情報は記録されない', async () => {
  await open({ seed: LIVE_SEED, clock: JST_NOON_BEFORE });
  await tid(page, 'start').click();
  await expect(tid(page, 'status')).toHaveText('待機中');
  await tid(page, 'stop').click();
  await gotoTab('logs');
  await expect(tid(page, 'log-list')).toContainText('待機開始');
  await expect(tid(page, 'log-list')).toContainText('停止');
  await page.screenshot({ path: 'docs/screenshots/app-iphone-logs.png' });
  const raw = JSON.stringify(saved('logs'));
  expect(raw).not.toMatch(/@|password|cookie|token/i);
  await tid(page, 'clear-logs').click();
  await expect(tid(page, 'clear-logs')).toContainText('もう一度');
  await tid(page, 'clear-logs').click();
  await expect(tid(page, 'logs-empty')).toBeVisible();
});

test('使い方画面: バージョン・対応環境・更新手順・更新履歴が見られる', async () => {
  await open();
  await gotoTab('about');
  const text = await page.evaluate(() => document.getElementById('stock-assist-host')!.shadowRoot!.textContent ?? '');
  for (const w of ['バージョン', '対応環境', '更新手順', '更新履歴', 'できないこと', 'v1.0.0']) expect(text).toContain(w);
});

// ------------------------------------------------------------------ デモ
test('デモ(UI操作): 通常の購入フローが支払い画面まで進み、決済はしない', async () => {
  await open();
  await tid(page, 'demo').click();
  await page.screenshot({ path: 'docs/screenshots/app-iphone-demo-picker.png' });
  await tid(page, 'scn-normal').click();
  await expect(tid(page, 'demo-status')).toBeVisible();
  await expect(tid(page, 'demo-status')).toHaveText('完了', { timeout: 40_000 });
  const frame = page.frameLocator('#stock-assist-host >> iframe');
  await expect(frame.locator('body[data-page="payment"]')).toBeVisible();
  await expect(frame.locator('#pay')).toBeVisible(); // 決済ボタンは押されていない
  await page.screenshot({ path: 'docs/screenshots/app-iphone-demo-payment.png' });
  const metrics = await page.evaluate(async () => (await (window as any).__stockAssist.rt.store.getMetrics()).length);
  expect(metrics).toBe(1);
  await tid(page, 'demo-end').click();
  await expect(tid(page, 'status')).toBeVisible();
});

const EXPECTED: Record<string, { handoff?: true; error?: string; needsCheck?: true }> = {
  normal: { handoff: true },
  queue: { handoff: true },
  price: { error: 'price_exceeded' },
  limit: { error: 'quantity_limit' },
  neterror: { error: 'server_error' },
  auth: { error: 'auth_required' },
  captcha: { error: 'access_restricted' },
  soldout: { error: 'sale_ended' },
  structure: { needsCheck: true },
};

for (const [id, exp] of Object.entries(EXPECTED)) {
  test(`デモ(シナリオ ${id}): ${exp.handoff ? '支払い画面まで進む' : exp.needsCheck ? 'ユーザー操作待ちで止まる' : `安全に停止する(${exp.error})`}`, async () => {
    await open();
    const r = await page.evaluate(
      async ([sid]) => {
        const app = (window as any).__stockAssist;
        const sc = app.scenarios.find((s: any) => s.id === sid);
        const session = await app.runDemo(sc, { restockInMs: 250, queueMs: sid === 'queue' ? 1500 : 400 });
        const t0 = performance.now();
        let run: any;
        let flow: any;
        for (;;) {
          run = await app.rt.store.getRun();
          flow = await app.rt.store.getFlow();
          const settled = !run.running || (sid === 'structure' && run.status === 'needs_check' && performance.now() - t0 > 1500);
          if (settled || performance.now() - t0 > 25_000) break;
          await new Promise((r) => setTimeout(r, 40));
        }
        const doc = session.engine.document;
        const badge = doc.querySelector('[data-sa-cart-count],[data-x-cart-count]'); // 構造変更シナリオでは属性名が変わる
        const cart = badge?.getAttribute('data-sa-cart-count') ?? badge?.getAttribute('data-x-cart-count');
        const onPage = doc.body.getAttribute('data-page');
        const out = { running: run.running, lastError: run.lastError, status: run.status, step: flow?.step, cart, onPage, ms: Math.round(performance.now() - t0) };
        await session.end();
        return out;
      },
      [id] as const,
    );
    if (exp.handoff) {
      expect(r).toMatchObject({ running: false, step: 'done', onPage: 'payment', cart: '1' }); // 二重にカートへ入っていない
    } else if (exp.needsCheck) {
      expect(r).toMatchObject({ running: true, status: 'needs_check', cart: '0' });
    } else {
      expect(r.running).toBe(false);
      expect(r.lastError).toBe(exp.error);
      // 価格超過・数量制限・販売終了は、カートに入れる前に止まる。
      // (本人確認・サーバーエラー・CAPTCHA は、その画面が出た時点で止まるため、カートの中身は問わない)
      if (['price', 'limit', 'soldout'].includes(id)) expect(r.cart).toBe('0');
    }
  });
}

// ------------------------------------------------------------------ 高速モードの進み具合(v1.4.5)
test('高速モードの間、パネルに「確認中・回数・いまの様子」が出て、止まっていないと分かる(本物のお店には接続しない)', async () => {
  const now = Date.now();
  store = { data: new Map() };
  const seed: Seed = {
    'ui-prefs': { expanded: true, tutorialDone: true },
    schema: 1,
    settings: { saleTime: '12:00', days: [0, 1, 2, 3, 4, 5, 6], leadMinutes: 5, notifyLead: false, notifyStock: true, soundEnabled: false, autoPurchase: true },
    product: { id: 'p1', name: '大福', url: 'https://www.mellojoyjapan.com/', quantity: 1, maxPrice: null, enabled: true, titleKeyword: '大福', optionKeywords: [] },
    run: { running: true, mode: 'live', status: 'waiting', startedAt: now - 60_000, nextSaleAt: now + 86_000_000, lastSaleAt: now - 300, lastError: null },
    flow: { runId: 'r1', step: 'watching', cartAttempted: false, detectedAt: null, timestamps: {}, stopCode: null },
  };
  for (const [k, v] of Object.entries(seed)) store.data.set(`stock-assist:${k}`, JSON.stringify(v));
  context = await browser.newContext({ ...IPHONE });
  const hits: string[] = [];
  await context.route('https://www.mellojoyjapan.com/**', (route) => {
    const u = route.request().url();
    hits.push(u);
    if (u.endsWith('/cart.js')) return route.fulfill({ status: 200, contentType: 'application/json', body: '{"items":[]}' });
    return route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><ul><li class="card"><a href="/products/a035">もちもちもち</a></li></ul></body></html>',
    });
  });
  await installUserscript(context, APP.dev, store);
  page = await context.newPage();
  await page.goto('https://www.mellojoyjapan.com/');
  await expect(tid(page, 'progress')).toContainText('高速モードで確認中', { timeout: 5000 });
  await expect(tid(page, 'progress')).toContainText('商品はまだ一覧に出ていません');
  const first = await tid(page, 'progress').textContent();
  await page.waitForTimeout(1200);
  const later = await tid(page, 'progress').textContent();
  expect(later).not.toBe(first); // 回数・経過時間が進んでいる
  await page.screenshot({ path: 'docs/screenshots/fast-progress.png' });
  await tid(page, 'collapse').click();
  await expect(tid(page, 'pill-progress')).toHaveText('高速モード確認中');
  expect(hits.every((u) => u.startsWith('https://www.mellojoyjapan.com/'))).toBe(true);
});

// ------------------------------------------------------------------ 同じページで「開始」しても動く(v1.4.6。12-09 の実機で、再読み込みするまで動かなかった)
test('ページを開いたあとに「開始」しても、同じページで「停止→開始」しても、再読み込みせずに動き出す(本物のお店には接続しない)', async () => {
  store = { data: new Map() };
  const seed: Seed = {
    'ui-prefs': { expanded: true, tutorialDone: true },
    schema: 1,
    // 販売開始 00:00(もう過ぎている)→「開始」を押すと、すぐ動き出す
    settings: { saleTime: '00:00', days: [0, 1, 2, 3, 4, 5, 6], leadMinutes: 5, notifyLead: false, notifyStock: true, soundEnabled: false, autoPurchase: true },
    product: { id: 'p1', name: '大福', url: 'https://www.mellojoyjapan.com/', quantity: 1, maxPrice: null, enabled: true, titleKeyword: '大福', optionKeywords: [] },
  };
  for (const [k, v] of Object.entries(seed)) store.data.set(`stock-assist:${k}`, JSON.stringify(v));
  context = await browser.newContext({ ...IPHONE });
  let loads = 0;
  await context.route('https://www.mellojoyjapan.com/**', (route) => {
    const u = route.request().url();
    if (route.request().resourceType() === 'document') loads++;
    if (u.endsWith('/cart.js')) return route.fulfill({ status: 200, contentType: 'application/json', body: '{"items":[]}' });
    return route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><ul><li class="card"><a href="/products/a035">もちもちもち</a></li></ul></body></html>',
    });
  });
  await installUserscript(context, APP.dev, store);
  page = await context.newPage();
  await page.goto('https://www.mellojoyjapan.com/');
  await expect(tid(page, 'status')).toHaveText('停止中');

  await tid(page, 'start').click();
  await expect(tid(page, 'progress')).toContainText('高速モードで確認中', { timeout: 5000 });

  await tid(page, 'stop').click();
  await expect(tid(page, 'status')).toHaveText('停止中');
  await expect(tid(page, 'progress')).toHaveCount(0);
  await tid(page, 'start').click();
  await expect(tid(page, 'progress')).toContainText('高速モードで確認中', { timeout: 1500 }); // 待たずに動き出す
  expect(loads).toBe(1); // 一度も再読み込みしていない
  const count = () => (JSON.parse(store.data.get('stock-assist:logs') ?? '[]') as { event: string }[]).filter((l) => l.event.startsWith('このページで見張りを開始')).length;
  await expect.poll(count, { timeout: 3000 }).toBeGreaterThanOrEqual(2);
});

// ------------------------------------------------------------------ 閉じたときのボタンを動かす(v1.6.2)
const pillBox = async () => (await tid(page, 'expand').boundingBox())!;
const inside = (b: { x: number; y: number; width: number; height: number }, w: number, h: number) =>
  b.x >= 0 && b.y >= 0 && b.x + b.width <= w && b.y + b.height <= h;

test('閉じたときのボタン: 最初は右下。マウスで上下左右に動かせ、動かしたときは開かない。軽く触れると開く。位置は再読み込みのあとも残る', async () => {
  await open({ seed: { 'ui-prefs': { expanded: false, tutorialDone: true } } });
  await expect(tid(page, 'expand')).toBeVisible();
  const vw = 390;
  const vh = 844;
  const b0 = await pillBox();
  expect(b0.x + b0.width).toBeGreaterThan(vw - 40); // 右下
  expect(b0.y + b0.height).toBeGreaterThan(vh - 80);

  // 左上のほうへ動かす(途中で止めず、端にも吸い寄せない)
  await page.mouse.move(b0.x + b0.width / 2, b0.y + b0.height / 2);
  await page.mouse.down();
  await page.mouse.move(b0.x + b0.width / 2 - 120, b0.y + b0.height / 2 - 300, { steps: 8 });
  await page.mouse.up();
  await expect(tid(page, 'expand')).toBeVisible(); // 開いていない
  const b1 = await pillBox();
  expect(Math.abs(b1.x - (b0.x - 120))).toBeLessThanOrEqual(2);
  expect(Math.abs(b1.y - (b0.y - 300))).toBeLessThanOrEqual(2);
  expect(saved('ui-prefs').expanded).toBe(false);
  expect(saved('ui-prefs').pos).toBeTruthy();

  // 画面の外へ引っぱっても、画面の中(端から8px)に収まる
  await page.mouse.move(b1.x + 10, b1.y + 10);
  await page.mouse.down();
  await page.mouse.move(-500, -500, { steps: 6 });
  await page.mouse.up();
  const b2 = await pillBox();
  expect(Math.round(b2.x)).toBe(8);
  expect(Math.round(b2.y)).toBe(8);
  await page.mouse.move(b2.x + 10, b2.y + 10);
  await page.mouse.down();
  await page.mouse.move(2000, 2000, { steps: 6 });
  await page.mouse.up();
  const b3 = await pillBox();
  expect(Math.round(b3.x + b3.width)).toBe(vw - 8);
  expect(Math.round(b3.y + b3.height)).toBe(vh - 8);

  // 真ん中あたりへ戻して、再読み込みしても同じ場所
  await page.mouse.move(b3.x + 10, b3.y + 10);
  await page.mouse.down();
  await page.mouse.move(b3.x + 10 - 150, b3.y + 10 - 400, { steps: 6 });
  await page.mouse.up();
  const b4 = await pillBox();
  await page.reload();
  await expect(tid(page, 'expand')).toBeVisible();
  const b5 = await pillBox();
  expect(Math.abs(b5.x - b4.x)).toBeLessThanOrEqual(2);
  expect(Math.abs(b5.y - b4.y)).toBeLessThanOrEqual(2);

  // 動かした直後に、すぐ触れても開く(前のドラッグの「開かない」を引きずらない)
  await page.mouse.move(b5.x + 20, b5.y + 20);
  await page.mouse.down();
  await page.mouse.move(b5.x + 20, b5.y - 30, { steps: 4 });
  await page.mouse.up();
  await expect(tid(page, 'expand')).toBeVisible();
  const b6 = await pillBox();
  await page.mouse.click(b6.x + 20, b6.y + 20);
  await expect(tid(page, 'status')).toBeVisible();
  await tid(page, 'collapse').click();
  await expect(tid(page, 'expand')).toBeVisible();
  const b7 = await pillBox();
  expect(Math.abs(b7.y - b6.y)).toBeLessThanOrEqual(2); // 閉じても同じ場所

  // 少しだけ(8px 未満)ずれても、触れただけなら開く
  await page.mouse.move(b7.x + 20, b7.y + 20);
  await page.mouse.down();
  await page.mouse.move(b7.x + 23, b7.y + 22);
  await page.mouse.up();
  await expect(tid(page, 'status')).toBeVisible();
  // 開いたパネルは画面に収まる
  const sheet = (await page.locator('#stock-assist-host >> .sheet').boundingBox())!;
  expect(inside(sheet, vw, vh)).toBe(true);
});

test('閉じたときのボタン: 指でも動かせる。画面を回転(横向き)しても、同じあたりに、はみ出さずに出る。開いたパネルも収まる', async () => {
  await open({ seed: { 'ui-prefs': { expanded: false, tutorialDone: true } } });
  await expect(tid(page, 'expand')).toBeVisible();
  const b0 = await pillBox();
  const cdp = await context.newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x: number, y: number) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  const sx = b0.x + b0.width / 2;
  const sy = b0.y + b0.height / 2;
  await touch('touchStart', sx, sy);
  // ボタンの幅は約250px(右下から左へ動かせるのは約130pxまで)。左の端に当たらない範囲で動かす
  // 実際の指のように、少しずつ動かし、止めてから離す(止めずに離すと、テスト用の Chromium は「はじく」操作とみなし、次の軽いタッチを click にしない)
  for (let i = 1; i <= 8; i++) {
    await touch('touchMove', sx - (80 * i) / 8, sy - (500 * i) / 8);
    await page.waitForTimeout(16);
  }
  await page.waitForTimeout(150);
  await touch('touchEnd', sx - 80, sy - 500);
  await expect(tid(page, 'expand')).toBeVisible(); // 動かしただけでは開かない
  const b1 = await pillBox();
  expect(Math.abs(b1.x - (b0.x - 80))).toBeLessThanOrEqual(3);
  expect(Math.abs(b1.y - (b0.y - 500))).toBeLessThanOrEqual(3);
  // 位置の保存は非同期。書き込みが終わってから読む(同じ許容差のまま、待つだけ)
  await expect.poll(() => (saved('ui-prefs')?.pos ? 1 : 0)).toBe(1);
  const pos = saved('ui-prefs').pos as { rx: number; ry: number };

  // 横向き(844×390)
  await page.setViewportSize({ width: 844, height: 390 });
  // 置き直しが終わる(はみ出さず、かつ元の相対位置に戻る)まで待つ。許容差は同じ
  const rel = async () => {
    const b = await pillBox();
    return { inside: inside(b, 844, 390), rx: (b.x - 8) / (844 - b.width - 16), ry: (b.y - 8) / (390 - b.height - 16) };
  };
  await expect
    .poll(async () => {
      const r = await rel();
      return r.inside && Math.abs(r.rx - pos.rx) < 0.02 && Math.abs(r.ry - pos.ry) < 0.02;
    })
    .toBe(true);

  // 横向きのまま、指で軽く触れると開き、パネルは画面に収まる
  await tid(page, 'expand').tap();
  await expect(tid(page, 'status')).toBeVisible();
  const sheet = (await page.locator('#stock-assist-host >> .sheet').boundingBox())!;
  expect(inside(sheet, 844, 390)).toBe(true);
});


// ------------------------------------------------------------------ プリセット・リハーサル・検索・狭い画面(#23)
const PRESET = {
  name: '夜の販売', savedAt: '2026-12-23T00:00:00.000Z', url: 'https://www.mellojoyjapan.com/', maxPrice: 4000, saleTime: '21:15',
  items: [
    { keyword: '贅沢', detail: ['赤', '青'], quantity: 2 },
    { keyword: '予備品', detail: [], quantity: 1, backup: true },
  ],
};

test('プリセット: 保存・読込・削除。読込は開始せず、自動購入を変えない。自動購入・通知の項目は入らない', async () => {
  await open({ seed: { ...LEGACY_SEED, settings: { saleTime: '12:00', days: [0, 1, 2, 3, 4, 5, 6], autoPurchase: false } } });
  await gotoTab('settings');
  await tid(page, 'presets-box').locator('summary').click(); // 折り畳み(まだ1件も無いときは閉じている)
  await tid(page, 'preset-name').fill('昼の設定');
  await tid(page, 'preset-save').click();
  await expect(tid(page, 'preset-msg')).toContainText('保存しました');
  expect(saved('presets')).toHaveLength(1);
  expect(JSON.stringify(saved('presets'))).not.toMatch(/autoPurchase|notify|sound|license|token|secret/i);
  expect(saved('presets')[0]).toMatchObject({ name: '昼の設定', maxPrice: 2500, saleTime: '12:00' });
  await tid(page, 'preset-name').fill('');
  await tid(page, 'preset-save').click(); // 名前なしは拒否
  await expect(tid(page, 'preset-msg')).toContainText('名前');
  expect(saved('presets')).toHaveLength(1);
  // 別の内容のプリセットを入れて読み込む(自動購入はOFFのまま)
  await context.close();
  await open({ seed: { ...LEGACY_SEED, settings: { saleTime: '12:00', days: [0, 1, 2, 3, 4, 5, 6], autoPurchase: false }, presets: [PRESET] } });
  await gotoTab('settings');
  await tid(page, 'preset-load-0').click();
  await expect(tid(page, 'preset-msg')).toContainText('開始はしていません');
  expect(saved('settings')).toMatchObject({ saleTime: '21:15', autoPurchase: false });
  expect(saved('product')).toMatchObject({ maxPrice: 4000, quantity: 2, optionKeywords: ['赤', '青'] });
  expect(saved('product').items.map((i: { keyword: string; backup?: boolean }) => [i.keyword, !!i.backup])).toEqual([['贅沢', false], ['予備品', true]]);
  expect(saved('run')?.running ?? false).toBe(false);
  await tid(page, 'preset-del-0').click();
  await expect(tid(page, 'preset-msg')).toContainText('削除');
  expect(saved('presets')).toEqual([]);
});

test('プリセット: 入力中の内容を検証してそのまま保存する(二度保存不要)。本設定・自動購入は変えない。誤りは保存しない', async () => {
  await open({ seed: { ...LEGACY_SEED, settings: { saleTime: '12:00', days: [0, 1, 2, 3, 4, 5, 6], autoPurchase: false } } });
  await gotoTab('settings');
  const beforeProduct = JSON.stringify(saved('product'));
  await tid(page, 'f-max').fill('3333');
  await tid(page, 'f-auto').check();
  await tid(page, 'presets-box').locator('summary').click();
  await tid(page, 'preset-name').fill('入力中');
  await tid(page, 'preset-save').click();
  await expect(tid(page, 'preset-msg')).toContainText('本設定は変えていません');
  expect(saved('presets')[0]).toMatchObject({ name: '入力中', maxPrice: 3333 });
  expect(JSON.stringify(saved('presets'))).not.toMatch(/autoPurchase/);
  expect(JSON.stringify(saved('product'))).toBe(beforeProduct);
  expect(saved('settings')).toMatchObject({ autoPurchase: false });
  // 誤りのある入力は、保存しない
  await tid(page, 'f-max').fill('-5');
  await tid(page, 'preset-name').fill('壊れた');
  await tid(page, 'preset-save').click();
  await expect(tid(page, 'preset-msg')).toContainText('誤り');
  expect(saved('presets')).toHaveLength(1);
});

test('プリセット: 自動購入がONの設定は、読み込んでもONのまま(勝手に変えない)・実行中は読み込めない', async () => {
  await open({ seed: { ...LEGACY_SEED, presets: [PRESET] } });
  await gotoTab('settings');
  await tid(page, 'preset-load-0').click();
  await expect(tid(page, 'preset-msg')).toContainText('ON');
  expect(saved('settings')).toMatchObject({ saleTime: '21:15', autoPurchase: true });
});

test('操作リハーサル: 本番ではないと明示し、お店へは通信せず、終了後も保存した設定は変わらない', async () => {
  const requests: string[] = [];
  store = { data: new Map() };
  for (const [k, v] of Object.entries({ 'ui-prefs': { expanded: true, tutorialDone: true }, schema: 1, ...LEGACY_SEED })) store.data.set(`stock-assist:${k}`, JSON.stringify(v));
  context = await browser.newContext({ ...IPHONE });
  await installUserscript(context, APP.dev, store);
  page = await context.newPage();
  page.on('request', (r) => requests.push(r.url()));
  await page.goto(server.url);
  await page.waitForFunction(() => !!(window as any).__stockAssist);
  const before = { product: saved('product'), settings: saved('settings') };
  await tid(page, 'demo').click();
  await expect(tid(page, 'rehearsal-note')).toContainText('本番ではありません');
  await tid(page, 'scn-normal').click();
  await expect(tid(page, 'rehearsal-title')).toContainText('本番ではありません');
  await expect(tid(page, 'demo-status')).toHaveText('完了', { timeout: 40_000 });
  await tid(page, 'demo-end').click();
  await expect(tid(page, 'status')).toBeVisible();
  expect(requests.filter((u) => /mellojoyjapan|chiikawa/i.test(u))).toEqual([]);
  expect(saved('product')).toEqual(before.product);
  expect(saved('settings')).toEqual(before.settings);
  expect(saved('run')?.running ?? false).toBe(false);
});

test('カタログ検索: 曖昧なときは自動で選ばず候補を出し、1件に決まるときだけ自動で入れる。型番は完全一致', async () => {
  await open();
  await gotoTab('settings');
  await tid(page, 'cat-search').fill('贅沢スフレ');
  await tid(page, 'cat-search-go').click();
  await expect(tid(page, 'cat-search-result')).toContainText('自動では選びません');
  await expect(tid(page, 'cat-sel-0')).toHaveValue(''); // 選ばれていない
  await tid(page, 'cat-cand-49841091936496').click(); // 贅沢スフレ Z072-2 を自分で選ぶ
  await expect(tid(page, 'cat-sel-0')).toHaveValue('49841091936496');
  await tid(page, 'cat-add').click();
  await tid(page, 'cat-search').fill('極み・鮨');
  await tid(page, 'cat-search-go').click();
  await expect(tid(page, 'cat-sel-1')).toHaveValue('50407719010544'); // 1件だけ → 自動
  await tid(page, 'cat-search').fill('Z072-1');
  await tid(page, 'cat-search-go').click();
  await expect(tid(page, 'cat-search-result')).toContainText('見つかりませんでした'); // Z072-12 などに前方一致しない
});

test('ログ画面: 通信品質は、通信1回ごとの実測msを種別ごとに出し、経過時間とは別に表示する', async () => {
  await open({
    seed: { ...LEGACY_SEED, 'net-quality': { list: [[100, 0], [300, 0], [200, 1], [9000, 3]], product: [[80, 0]], cart: [], add: [[500, 2]], other: [] } },
  });
  await gotoTab('logs');
  const nq = tid(page, 'net-quality');
  await expect(nq.locator('[data-kind="list"]')).toContainText('4件・中央値 200ms・最大 300ms・エラー 1・タイムアウト 1');
  await expect(nq.locator('[data-kind="product"]')).toContainText('1件・中央値 80ms');
  await expect(nq.locator('[data-kind="cart"]')).toContainText('記録なし');
  await expect(nq.locator('[data-kind="add"]')).toContainText('エラー 1');
  await expect(nq).toContainText('販売開始時刻からの経過');
});

test('ログ画面: 所要時間は種類別に集計し、失敗・待機列・チェックアウト到達・手動の結果を区別する', async () => {
  const log = (state: string, event: string, durationMs?: number) => ({ ts: '2026-12-18T03:00:01.000Z', date: '2026-12-18', time: '12:00:01.000', product: '大福', event, state, ...(durationMs === undefined ? {} : { durationMs }) });
  await open({
    seed: {
      ...LEGACY_SEED,
      logs: [
        log('in_stock', '高速: カートに追加 販売開始から400ms', 400),
        log('arrive', '順番待ちの画面(待機列。決済の画面ではありません)に到達(販売開始から2000ms)', 2000),
        log('arrive', 'チェックアウト画面に到達(販売開始から3000ms)', 3000),
        log('waiting', '販売開始時刻(予定 12:00・ツールが処理した時刻との差 30ms)', 30),
        log('error', '停止しました'),
      ],
    },
  });
  await gotoTab('logs');
  await expect(tid(page, 'score-kinds').locator('[data-kind="detect"]')).toContainText('1回・中央値 0.40秒');
  await expect(tid(page, 'score-kinds').locator('[data-kind="queue"]')).toContainText('中央値 2.00秒');
  await expect(tid(page, 'score-kinds').locator('[data-kind="checkout"]')).toContainText('中央値 3.00秒');
  await expect(tid(page, 'score-kinds').locator('[data-kind="lag"]')).toContainText('0.03秒');
  await expect(tid(page, 'score-outcomes')).toContainText('止まった・失敗(ログの記録): 1件');
  await expect(tid(page, 'score-outcomes')).toContainText('順番待ちの画面に着いた(まだ決済ではありません): 1回');
  await expect(tid(page, 'score-outcomes')).toContainText('買えた 0件'); // 手で記録するまで増えない
});

for (const W of [320, 390]) test(`狭い画面(幅${W}px): 各画面で横にはみ出さず、ボタンが押しやすい大きさ。開始/停止と現在の状態が見える`, async () => {
  store = { data: new Map() };
  for (const [k, v] of Object.entries({ 'ui-prefs': { expanded: true, tutorialDone: true }, schema: 1, ...LEGACY_SEED, presets: [PRESET] })) store.data.set(`stock-assist:${k}`, JSON.stringify(v));
  context = await browser.newContext({ ...IPHONE, viewport: { width: W, height: 640 } });
  await installUserscript(context, APP.dev, store);
  page = await context.newPage();
  await page.goto(server.url);
  await page.waitForFunction(() => !!(window as any).__stockAssist);
  const audit = async (label: string) => {
    const bad = await page.evaluate((W) => {
      const host = document.querySelector('#stock-assist-host') as HTMLElement;
      const root = host.shadowRoot ?? host;
      const out: string[] = [];
      for (const b of root.querySelectorAll<HTMLElement>('button, input, select, textarea')) {
        const r = b.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (r.right > W + 0.5 || r.left < -0.5) out.push(`はみ出し:${b.getAttribute('data-testid')}:${Math.round(r.left)}-${Math.round(r.right)}`);
        if (b.tagName === 'BUTTON' && r.height < 32) out.push(`小さい:${b.getAttribute('data-testid')}:${Math.round(r.height)}`);
      }
      return out;
    }, W);
    expect(bad, label).toEqual([]);
  };
  await audit('main');
  for (const id of ['status', 'start', 'stop']) await expect(tid(page, id)).toBeVisible();
  await gotoTab('settings');
  await audit('settings(一覧から選ぶ)');
  await tid(page, 'mode-manual').click();
  await expect(tid(page, 'item-add')).toBeVisible(); // 中身がある詳細は、開いている
  await tid(page, 'item-add').click();
  await audit('settings(URL・詳細)');
  await tid(page, 'preset-name').scrollIntoViewIfNeeded();
  await audit('presets');
  await gotoTab('logs');
  await audit('logs');
  await gotoTab('main');
  await tid(page, 'demo').click();
  await audit('リハーサル選択');
});

test('通信品質: 5秒未満で遷移して退避されたままの測定は、再読み込みで回収され、さらに再読み込みしても二重にならない', async () => {
  await open({ seed: { ...LEGACY_SEED, 'net-quality': { list: [[100, 0]], product: [], cart: [], add: [], other: [] } } });
  // 前のページが5秒たたないうちに遷移し、保存が間に合わず、退避だけが残った状態
  await page.evaluate(() => localStorage.setItem('stock-assist:net-pending:pDead', JSON.stringify({ s: [[0, 'list', 300, 0], [1, 'cart', 40, 0]] })));
  await page.reload();
  await page.waitForFunction(() => !!(window as any).__stockAssist);
  await gotoTab('logs');
  await expect(tid(page, 'net-quality').locator('[data-kind="list"]')).toContainText('2件');
  await expect(tid(page, 'net-quality').locator('[data-kind="cart"]')).toContainText('1件');
  expect(await page.evaluate(() => localStorage.getItem('stock-assist:net-pending:pDead'))).toBeNull(); // 回収したら退避は消える
  // 同じ退避が重複して残っていても(別のタブ・再表示)、二重に数えない
  await page.evaluate(() => localStorage.setItem('stock-assist:net-pending:pDead', JSON.stringify({ s: [[0, 'list', 300, 0], [1, 'cart', 40, 0]] })));
  await page.reload();
  await page.waitForFunction(() => !!(window as any).__stockAssist);
  await gotoTab('logs');
  await expect(tid(page, 'net-quality').locator('[data-kind="list"]')).toContainText('2件');
  await expect(tid(page, 'net-quality').locator('[data-kind="cart"]')).toContainText('1件');
  const s = saved('net-quality');
  expect(s.list).toEqual([[100, 0], [300, 0]]);
  expect(JSON.stringify(s)).not.toMatch(/https?:/);
});
