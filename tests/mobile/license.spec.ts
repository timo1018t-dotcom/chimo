import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { startLicenseServer, type DevServer } from '../license/devServer';
import { installUserscript, IPHONE, launchBrowser, startServer, tid, type TestServer } from './support';

// LICENSE_APP_FILE を指定すると、難読化したビルド(.obf)など別のファイルで同じテストを実行できる
const APP = resolve(process.cwd(), process.env['LICENSE_APP_FILE'] ?? 'dist-mobile/StockAssist-Mobile.devlic.user.js');
const PID = 'stock-assist-mobile';

let browser: Browser;
let site: TestServer;
let lic: DevServer;
const contexts: BrowserContext[] = [];

test.beforeAll(async () => {
  browser = await launchBrowser();
  site = await startServer();
  mkdirSync('docs/screenshots', { recursive: true });
});
test.afterAll(async () => {
  await browser.close();
  await site.close();
});
test.beforeEach(async () => {
  lic = await startLicenseServer();
});
test.afterEach(async () => {
  for (const c of contexts.splice(0)) await c.close();
  await lic.close();
});

interface Phone {
  context: BrowserContext;
  page: Page;
  store: { data: Map<string, string> };
}

/** 1台の iPhone(保存領域・IndexedDB が独立したブラウザ環境)を開く */
async function phone(o: { seed?: Record<string, unknown>; apiOverride?: string } = {}): Promise<Phone> {
  const store = { data: new Map<string, string>() };
  const seed = { 'ui-prefs': { expanded: true, tutorialDone: true }, schema: 1, ...(o.seed ?? {}) };
  for (const [k, v] of Object.entries(seed)) store.data.set(`stock-assist:${k}`, JSON.stringify(v));
  const context = await browser.newContext({ ...IPHONE });
  contexts.push(context);
  const init = `window.__SA_LICENSE__ = ${JSON.stringify({ api: o.apiOverride ?? lic.url, pubkey: JSON.stringify(lic.rig.pubJwk) })};`;
  await installUserscript(context, APP, store, { extraInit: init });
  const page = await context.newPage();
  await page.goto(site.url);
  await page.waitForFunction(() => !!(window as any).__stockAssist);
  return { context, page, store };
}

async function newKey(ref = `note-${Math.random().toString(36).slice(2, 8)}`) {
  const r = await lic.rig.service.issueLicense({ productId: PID, purchaseReference: ref });
  if (!r.ok) throw new Error('issue failed');
  return r;
}

/** 有料版か(無料版の表示が「有料版」になっている) */
const paid = (p: Phone) => expect(tid(p.page, 'tier-badge')).toHaveText('有料版');
const free = (p: Phone) => expect(tid(p.page, 'tier-badge')).toHaveText('無料版');

async function activateOn(p: Phone, key: string) {
  // 無料版(v1.5.6〜): 認証の画面は「ライセンスキーを入力」から開く
  if ((await tid(p.page, 'lic-key').count()) === 0) await tid(p.page, 'to-license').click();
  await tid(p.page, 'lic-key').fill(key);
  await tid(p.page, 'lic-activate').click();
}

test('初回起動: 認証なしで無料版として使える。有料版限定の項目は押せず、購入の案内と、認証の画面への入口がある', async () => {
  const p = await phone();
  await free(p);
  await expect(tid(p.page, 'start')).toBeVisible(); // 無料版でも開始・デモは使える
  await expect(tid(p.page, 'demo')).toBeVisible();
  await expect(tid(p.page, 'lic-key')).toHaveCount(0); // 認証の画面で止めない
  await expect(tid(p.page, 'buy-paid')).toHaveAttribute('href', /note\.com\/famous_turkey257\/n\/nd6cfcf910207/);
  await tid(p.page, 'tab-settings').click();
  for (const id of ['f-url', 'f-keyword', 'f-options', 'f-qty', 'from-page']) await expect(tid(p.page, id)).toBeDisabled();
  await expect(tid(p.page, 'f-url')).toHaveValue('https://www.mellojoyjapan.com/');
  await expect(tid(p.page, 'f-qty')).toHaveValue('1');
  await expect(tid(p.page, 'item-add')).toHaveCount(0);
  await expect(tid(p.page, 'f-catalog')).toHaveCount(0); // 一覧から選ぶのは有料版
  await expect(tid(p.page, 'paid-only').first()).toHaveText('有料版限定');
  await p.page.screenshot({ path: 'docs/screenshots/free-settings.png' });
  // 認証の画面は「ライセンスキーを入力」から。「無料版のまま使う」で戻れる
  await tid(p.page, 'to-license').click();
  await expect(tid(p.page, 'lic-key')).toBeVisible();
  const text = await p.page.evaluate(() => document.getElementById('stock-assist-host')!.shadowRoot!.textContent ?? '');
  for (const w of ['有料版への切り替え', 'ライセンスキーの入手', '機種変更', 'お問い合わせ']) expect(text).toContain(w);
  await p.page.screenshot({ path: 'docs/screenshots/license-gate.png' });
  await tid(p.page, 'lic-back-free').click();
  await expect(tid(p.page, 'lic-key')).toHaveCount(0);
  await free(p);
});

test('無料版の制限は内部にも効く: 保存してある有料版の設定(商品名・個数3)があっても、実行に使うのはトップページ・個数1', async () => {
  const saved = { id: 'p1', name: '鮨', url: 'https://www.mellojoyjapan.com/collections/x', quantity: 3, maxPrice: 4000, enabled: true, titleKeyword: '鮨', optionKeywords: ['いくら'] };
  const p = await phone({ seed: { product: saved } });
  await free(p);
  const active = await p.page.evaluate(async () => ((await (window as any).__stockAssist.rt.call({ t: 'state' })).data as any).activeProduct);
  expect(active).toMatchObject({ url: 'https://www.mellojoyjapan.com/', quantity: 1, maxPrice: 4000 });
  expect(active.titleKeyword).toContain('モメンドウフ'); // 決まった一覧
  expect(active.titleKeyword).not.toContain('鮨'); // 保存してある商品名は使わない
  expect(JSON.parse(p.store.data.get('stock-assist:product')!)).toMatchObject({ titleKeyword: '鮨', quantity: 3 }); // 保存してある設定は変えない
});

test('正しいキーで認証 → 購入支援パネルが使える。設定にライセンス情報(マスク表示・1/1)', async () => {
  const k = await newKey();
  const p = await phone();
  await activateOn(p, k.key);
  await paid(p); // 認証したら、その場で有料版
  await expect(tid(p.page, 'start')).toBeVisible();
  await expect(tid(p.page, 'buy-paid')).toHaveCount(0); // 購入の案内は出さない
  await tid(p.page, 'tab-settings').click();
  await expect(tid(p.page, 'cat-sel-0')).toBeEnabled(); // 制限が外れる(有料版は、一覧から商品を選ぶ)
  await expect(tid(p.page, 'cat-add')).toBeVisible();
  await expect(tid(p.page, 'lic-state')).toHaveText('有効');
  await expect(tid(p.page, 'lic-installs')).toHaveText('1/1');
  await expect(tid(p.page, 'lic-masked')).toHaveText(`SAM-****-****-****-${k.keyHint}`);
  await expect(tid(p.page, 'lic-last')).not.toHaveText('-');
  const shown = await p.page.evaluate(() => document.getElementById('stock-assist-host')!.shadowRoot!.textContent ?? '');
  expect(shown).not.toContain(k.key); // 画面に平文のキーは出ない
  await p.page.screenshot({ path: 'docs/screenshots/license-settings.png' });
  // 保存内容にも平文のキーは無い
  expect([...p.store.data.values()].join('')).not.toContain(k.key);
  expect([...p.store.data.values()].join('')).not.toContain(k.key.replace(/-/g, ''));
});

test('誤ったキーは拒否され、日本語のエラーが出る', async () => {
  const p = await phone();
  await activateOn(p, 'SAM-0000-0000-0000-0000');
  await expect(tid(p.page, 'lic-flash')).toContainText('ライセンスキーを確認できませんでした');
  await expect(tid(p.page, 'lic-key')).toBeVisible(); // 有料版にはならない(認証の画面のまま)
  await activateOn(p, 'abc');
  await expect(tid(p.page, 'lic-flash')).toContainText('ライセンスキー');
});

test('再読み込み(Safari再起動に相当)しても認証状態が維持され、勝手に再認証を求めない。鍵は非抽出で保管される', async () => {
  const k = await newKey();
  const p = await phone();
  await activateOn(p, k.key);
  await expect(tid(p.page, 'start')).toBeVisible();
  await p.page.reload();
  await p.page.waitForFunction(() => !!(window as any).__stockAssist);
  await expect(tid(p.page, 'start')).toBeVisible();
  await expect(tid(p.page, 'lic-key')).toHaveCount(0);
  const diag = await p.page.evaluate(async () => (await (window as any).__stockAssist.license.diagnostics()) as { keyStore: string; transport: string });
  expect(diag.keyStore).toBe('indexeddb-nonextractable');
  expect(diag.transport).toBe('fetch');
  // 保管された秘密鍵を JavaScript から取り出せない(非抽出)
  const extractable = await p.page.evaluate(
    () =>
      new Promise<boolean | string>((resolve) => {
        const open = indexedDB.open('stock-assist-license', 1);
        open.onsuccess = () => {
          const r = open.result.transaction('keys', 'readonly').objectStore('keys').get('install-key-v1');
          r.onsuccess = async () => {
            try {
              await crypto.subtle.exportKey('jwk', r.result.privateKey);
              resolve(true);
            } catch (e) {
              resolve(r.result.privateKey.extractable === false ? false : String(e));
            }
          };
        };
      }),
  );
  expect(extractable).toBe(false);
});

test('同じキーを別の端末環境で使う → 拒否(案内の文言)。元の端末は使い続けられる', async () => {
  const k = await newKey();
  const a = await phone();
  await activateOn(a, k.key);
  await expect(tid(a.page, 'start')).toBeVisible();
  const b = await phone();
  await activateOn(b, k.key);
  await expect(tid(b.page, 'lic-flash')).toContainText('既に別の端末環境で登録されています');
  await tid(b.page, 'lic-back-free').click();
  await free(b);
  await expect(tid(a.page, 'start')).toBeVisible();
  await b.page.screenshot({ path: 'docs/screenshots/license-denied.png' });
});

test('販売ファイルだけをコピーしても(認証なし)、無料版としてしか動かない', async () => {
  const other = await phone();
  await free(other);
});

test('2台から同時に認証しても、片方だけが成功する', async () => {
  const k = await newKey();
  const [a, b, c] = await Promise.all([phone(), phone(), phone()]);
  await Promise.all([activateOn(a, k.key), activateOn(b, k.key), activateOn(c, k.key)]);
  await expect.poll(async () => (await Promise.all([a, b, c].map(async (p) => ((await tid(p.page, 'tier-badge').count()) > 0 && (await tid(p.page, 'tier-badge').first().textContent({ timeout: 1000 }).catch(() => '')) === '有料版' ? 1 : 0) as number))).reduce((x, y) => x + y, 0)).toBe(1);
  expect(lic.rig.raw.prepare("SELECT COUNT(*) n FROM installations WHERE status='active'").get()).toEqual({ n: 1 });
});

test('機種変更: 旧端末で登録を解除(2回タップ)→ 新端末で認証できる', async () => {
  const k = await newKey();
  const oldPhone = await phone();
  await activateOn(oldPhone, k.key);
  await tid(oldPhone.page, 'tab-settings').click();
  await tid(oldPhone.page, 'lic-release').click();
  await expect(tid(oldPhone.page, 'lic-release')).toContainText('もう一度');
  await tid(oldPhone.page, 'lic-release').click();
  await free(oldPhone); // 解除したら無料版に戻る
  const newPhone = await phone();
  await activateOn(newPhone, k.key);
  await paid(newPhone);
});

test('端末が使えない場合の申請(キーの有無を区別せず受け付ける)', async () => {
  const k = await newKey();
  const p = await phone();
  await tid(p.page, 'to-license').click();
  await tid(p.page, 'lic-reset-toggle').click();
  await tid(p.page, 'lic-reset-key').fill(k.key);
  await tid(p.page, 'lic-reset-reason').fill('端末を紛失した');
  // 連絡先が無いと管理者が返信できないため、必須(通信せずに案内する)
  lic.requests.length = 0;
  await tid(p.page, 'lic-reset-send').click();
  await expect(tid(p.page, 'lic-flash')).toContainText('ご連絡先を入力してください');
  expect(lic.requests.length).toBe(0);
  await tid(p.page, 'lic-reset-contact').fill('me@example.test');
  await tid(p.page, 'lic-reset-send').click();
  await expect(tid(p.page, 'lic-flash')).toContainText('申請を受け付けました');
  expect((await lic.rig.service.listResetRequests()).length).toBe(1);
});

test('管理者が無効化 → 次の認証更新で利用停止になり、実行中の待機も止まる', async () => {
  const k = await newKey();
  const p = await phone({ seed: { product: { id: 'p1', name: 'テスト', url: 'https://www.mellojoyjapan.com/products/x', quantity: 1, maxPrice: null, enabled: true } } });
  await activateOn(p, k.key);
  await tid(p.page, 'start').click();
  // 実行時刻が販売開始時刻(既定12:00)より後なら、すぐ開始して「販売開始」と表示される
  await expect(tid(p.page, 'status')).toHaveText(/待機中|販売開始/);
  await lic.rig.service.setStatus(k.id, 'revoke', 'admin');
  await p.page.evaluate(() => (window as any).__stockAssist.checkLicense());
  await free(p); // 無料版に戻る
  await tid(p.page, 'tab-settings').click();
  await expect(tid(p.page, 'lic-card')).toHaveCount(0); // 使えなくなったキーの情報を「有効」と見せない(v1.5.8)
  await tid(p.page, 'to-license').click();
  await expect(tid(p.page, 'lic-note')).toContainText('ご利用いただけません');
  const run = JSON.parse(p.store.data.get('stock-assist:run')!);
  expect(run.running).toBe(false); // 待機も止まっている
});

test('認証サーバーに接続できなくても、認証済みの端末は(猶予の範囲で)使い続けられる。未認証の端末は使えない', async () => {
  const k = await newKey();
  const p = await phone();
  await activateOn(p, k.key);
  await expect(tid(p.page, 'start')).toBeVisible();
  await p.context.route(`${lic.url}/**`, (r) => r.abort());
  await p.page.reload();
  await p.page.waitForFunction(() => !!(window as any).__stockAssist);
  await expect(tid(p.page, 'start')).toBeVisible();
  // 未認証の端末は、サーバーに届かなければ認証できない
  const q = await phone({ apiOverride: 'http://127.0.0.1:9' });
  await activateOn(q, k.key);
  await expect(tid(q.page, 'lic-flash')).toContainText('認証サーバーに接続できませんでした');
  await expect(tid(q.page, 'lic-key')).toBeVisible(); // 有料版にはならない
});

test('認証済みなら、デモ(購入フロー)が最後まで動き、認証のための通信が購入フローの最中に起きない', async () => {
  const k = await newKey();
  const p = await phone();
  await activateOn(p, k.key);
  await expect(tid(p.page, 'start')).toBeVisible();
  lic.requests.length = 0;
  const r = await p.page.evaluate(async () => {
    const app = (window as any).__stockAssist;
    const sc = app.scenarios.find((s: any) => s.id === 'normal');
    const session = await app.runDemo(sc, { restockInMs: 300, queueMs: 200 });
    const t0 = performance.now();
    for (;;) {
      const run = await app.rt.store.getRun();
      if (!run.running || performance.now() - t0 > 15_000) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    const flow = await app.rt.store.getFlow();
    await session.end();
    return flow.step;
  });
  expect(r).toBe('done');
  expect(lic.requests.length).toBe(0); // 認証の通信は発生していない(購入支援の主要処理から分離されている)
});

test('利用者に見せる画面・送るデータに、秘密(パスワード・Cookie・秘密鍵)は含まれない', async () => {
  const k = await newKey();
  const p = await phone();
  const bodies: string[] = [];
  p.page.on('request', (rq) => {
    if (rq.url().startsWith(lic.url)) bodies.push(`${rq.method()} ${rq.url()} ${rq.postData() ?? ''} ${JSON.stringify(rq.headers())}`);
  });
  await activateOn(p, k.key);
  await expect(tid(p.page, 'start')).toBeVisible();
  await p.page.evaluate(() => (window as any).__stockAssist.license.refresh());
  const wire = bodies.join('\n');
  expect(wire).toContain('/api/v1/license/activate');
  expect(wire).not.toMatch(/"d":/); // 秘密鍵の成分は送らない
  expect(wire.toLowerCase()).not.toContain('cookie:');
  expect(wire).not.toMatch(/password/i);
});
