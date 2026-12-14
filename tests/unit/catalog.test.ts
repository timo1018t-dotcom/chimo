// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FAST_POLICY as MJ_FAST, MellojoyAdapter, resetMellojoyState } from '../../src/adapters/mellojoy';
import { itemsOf, runFastItems } from '../../src/content/fastitems';
import type { FastDeps } from '../../src/content/fastpath';
import { Controller, type Bridge } from '../../src/content/controller';
import { CATALOG, cartLink, catalogById, catalogKeyword } from '../../src/core/catalog';
import { DEFAULT_SETTINGS } from '../../src/core/defaults';
import type { Product } from '../../src/types';
import type { CtxResponse } from '../../src/types/messages';
import { makeService } from './helpers';

const ORIGIN = 'https://www.mellojoyjapan.com';
// ちょうどの分から30秒ずらす(Controller は確認を遅らせない。遅らせる動きは fastpath.test で確かめる)
const SALE = new Date('2026-12-05T03:00:30Z').getTime();
const TOFU = 50772836188400; // モメンドウフ(ムースクリーム)

describe('商品カタログ', () => {
  it('63件・種類IDはすべて違う正の整数・名前とコードがある', () => {
    expect(CATALOG.length).toBe(63);
    expect(new Set(CATALOG.map((c) => c.variantId)).size).toBe(63);
    for (const c of CATALOG) {
      expect(Number.isSafeInteger(c.variantId) && c.variantId > 0).toBe(true);
      expect(c.name.length).toBeGreaterThan(0);
      expect(c.code).toMatch(/^[A-Z]\d{3}(-\d+)?$/);
    }
  });
  it('カートリンクと、一覧で探すときの言葉', () => {
    const tofu = catalogById(TOFU)!;
    expect(tofu.name).toBe('モメンドウフ(ムースクリーム)'.replace('(', '（').replace(')', '）'));
    expect(catalogKeyword(tofu)).toBe('モメンドウフ');
    expect(cartLink(ORIGIN, TOFU, 2)).toBe(`${ORIGIN}/cart/${TOFU}:2`);
    expect(cartLink(`${ORIGIN}/`, TOFU, 0)).toBe(`${ORIGIN}/cart/${TOFU}:1`);
  });
});

function bridgeFor(service: ReturnType<typeof makeService>['service']): Bridge {
  const call = async <T,>(req: Parameters<typeof service.handle>[0]) => {
    const r = await service.handle(req);
    return r.ok ? (r.data as T) : null;
  };
  return {
    ctx: async () => (await call<CtxResponse>({ t: 'ctx' })) as CtxResponse,
    flow: (patch, status, log) => call({ t: 'flow', patch, ...(status ? { status } : {}), ...(log ? { log } : {}) }),
    notify: async (key, title, message, kind, markT5) => (await call<boolean>({ t: 'notify', key, title, message, kind, ...(markT5 ? { markT5 } : {}) })) ?? false,
    halt: async (code, reason) => void (await call({ t: 'halt', code, reason })),
  };
}

// ------------------------------------------------------------------ カタログで選んだ商品を、まとめて買う(v1.6.0)
const PLAIN = 49841091936496; // 贅沢スフレ Z072-2(枠のボタンの種類)
const SALT = 49612062621936; // 贅沢スフレ Z072-5(同じ商品の別の種類)
const SUSHI = 50407719010544; // 極み・鮨 A039
const GINGER = 51244933808368; // クリスマスジンジャーブレッドシリーズ Z094
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
const html = (b: string) => new Response(b, { status: 200, headers: { 'Content-Type': 'text/html' } });
/** 一覧の枠(商品リンク+「カートに追加」のボタン)。本物のお店の形をまねた模擬 */
const card = (h: string, title: string, id: number, enabled = true) =>
  `<li class="card"><a href="/products/${h}">${title}</a><form action="/cart/add" method="post"><input type="hidden" name="id" value="${id}"><button type="submit" name="add"${enabled ? '' : ' disabled'}>カートに追加</button></form></li>`;
const OLD = card('stocking', 'もちもちもち - クリスマス ストッキングのクリームわん【Z095】', 111);
const listing = (...cards: string[]) => `<ul>${[OLD, ...cards].join('')}</ul>`;
const souffleJs = (plain: boolean, salt: boolean) =>
  json({ title: 'ムースクリーム——ミディアムサイズ(中号)メロジョイ贅沢スフレ【Z072】', variants: [{ id: PLAIN, title: 'プレーン', public_title: 'プレーン', available: plain, price: 239900 }, { id: SALT, title: 'シーソルト', public_title: 'シーソルト', available: salt, price: 239900 }] });
const SOUFFLE_TITLE = 'ムースクリーム——ミディアムサイズ(中号)メロジョイ贅沢スフレ【Z072】';
const FOUR: Product['items'] = [
  { keyword: '贅沢スフレ', detail: [], quantity: 2, variantId: PLAIN },
  { keyword: '贅沢スフレ', detail: [], quantity: 1, variantId: SALT },
  { keyword: '極み・鮨', detail: [], quantity: 1, variantId: SUSHI },
  { keyword: 'クリスマスジンジャーブレッドシリーズ', detail: [], quantity: 3, variantId: GINGER },
];
const catProduct = (items: Product['items']): Product => ({ id: 'p1', name: 'x', url: `${ORIGIN}/`, quantity: items![0]!.quantity, maxPrice: null, enabled: true, titleKeyword: items![0]!.keyword, variantId: items![0]!.variantId!, ...(items!.length >= 2 ? { items } : {}) });

type Route = (url: string, n: number) => Response | Promise<Response>;
function rig(route: Route) {
  let clock = SALE;
  const calls: string[] = [];
  const logs: string[] = [];
  let listCount = 0;
  const deps: FastDeps = {
    fetch: async (url) => {
      const u = url.replace(/[?&]_sa=\d+/, '');
      calls.push(u.replace(ORIGIN, ''));
      clock += 70;
      if (u === `${ORIGIN}/`) listCount++;
      return route(u, listCount);
    },
    now: () => clock,
    sleep: async (ms) => void (clock += ms),
    parseHtml: (h) => new DOMParser().parseFromString(h, 'text/html'),
    adapter: MellojoyAdapter,
    shouldContinue: () => true,
    markAttempt: async () => undefined,
    log: (m) => void logs.push(m),
    directCheckout: true,
    bustCache: true,
    listingCard: true,
  };
  return { deps, calls, logs, at: () => clock };
}
const POLICY = { ...MJ_FAST, maxInFlight: 1 };

describe('カタログで選んだ商品を、まとめて1つのチェックアウトで買う(v1.6.0)', () => {
  it('itemsOf: カタログの商品は1つでも「アイテムの一覧」として扱う。カタログでない1つの商品は今までどおり', () => {
    expect(itemsOf(catProduct([FOUR![0]!]))).toEqual([{ keyword: '贅沢スフレ', detail: [], quantity: 2, variantId: PLAIN }]);
    expect(itemsOf({ id: 'p', name: 'x', url: `${ORIGIN}/`, quantity: 1, maxPrice: null, enabled: true, titleKeyword: '鮨' })).toBeNull();
    expect(itemsOf(catProduct(FOUR))).toHaveLength(4);
  });

  it('4つとも買える: 一覧1回+(同じ商品の別の種類のための)商品データ1回で、4つを1つのリンクにまとめる', async () => {
    const r = rig((u) => {
      if (u === `${ORIGIN}/`) return html(listing(card('souffle', SOUFFLE_TITLE, PLAIN), card('sushi', 'ムースクリーム - メロジョイ極み・鮨【A039】', SUSHI), card('ginger', 'ムースクリーム-クリスマスジンジャーブレッドシリーズ【Z094】', GINGER)));
      if (u.endsWith('/products/souffle.js')) return souffleJs(true, true);
      throw new Error(`想定外の通信: ${u}`);
    });
    const res = await runFastItems(catProduct(FOUR), SALE, POLICY, r.deps);
    expect(res).toMatchObject({ status: 'direct', url: `${ORIGIN}/cart/${PLAIN}:2,${SALT}:1,${SUSHI}:1,${GINGER}:3` });
    expect(r.calls).toEqual(['/', '/products/souffle.js']);
  });

  it('2つが売り切れ: 買える2つだけでチェックアウトへ(全体を失敗にしない)。売り切れの枠の商品データは読まない', async () => {
    const r = rig((u) => {
      if (u === `${ORIGIN}/`) return html(listing(card('souffle', SOUFFLE_TITLE, PLAIN), card('sushi', 'メロジョイ極み・鮨【A039】', SUSHI, false), card('ginger', 'クリスマスジンジャーブレッドシリーズ【Z094】', GINGER)));
      if (u.endsWith('/products/souffle.js')) return souffleJs(true, false);
      throw new Error(`想定外の通信: ${u}`);
    });
    const res = await runFastItems(catProduct(FOUR), SALE, POLICY, r.deps);
    expect(res).toMatchObject({ status: 'direct', url: `${ORIGIN}/cart/${PLAIN}:2,${GINGER}:3` });
    expect(r.calls.some((c) => c.includes('sushi'))).toBe(false);
    expect(r.logs.join('\n')).toContain('入れなかったアイテム: 2(売り切れ),3(売り切れ)');
  });

  it('全部売り切れ: どれもカートに入れず、時間まで確かめて終わる(選んでいない商品は入れない)', async () => {
    const r = rig((u) => {
      if (u === `${ORIGIN}/`) return html(listing(card('souffle', SOUFFLE_TITLE, PLAIN, false), card('sushi', '極み・鮨【A039】', SUSHI, false), card('ginger', 'ジンジャーブレッド【Z094】', GINGER, false), card('other', 'ほかの商品', 999)));
      throw new Error(`想定外の通信: ${u}`);
    });
    const res = await runFastItems(catProduct(FOUR), SALE, POLICY, r.deps);
    expect(res.status).toBe('timeout');
    expect(r.calls.every((c) => c === '/')).toBe(true);
  });

  it('一覧にまだ出ていない間は待ち、出た確認で、そのとき買えるものをまとめる(待ちすぎない)', async () => {
    const r = rig((u, n) => {
      if (u === `${ORIGIN}/`) return html(n < 4 ? listing() : listing(card('sushi', '極み・鮨【A039】', SUSHI), card('ginger', 'ジンジャーブレッド【Z094】', GINGER)));
      if (u.endsWith('.js')) throw new Error('出ていない商品の商品データは読まない');
      throw new Error(`想定外の通信: ${u}`);
    });
    const res = await runFastItems(catProduct(FOUR), SALE, POLICY, r.deps);
    expect(res).toMatchObject({ status: 'direct', url: `${ORIGIN}/cart/${SUSHI}:1,${GINGER}:3` });
    expect(r.calls.filter((c) => c === '/').length).toBe(4);
    // v1.6.1: 状態を商品ごとに残す(一覧に出ていない = 未陳列)
    expect(r.logs.join('\n')).toContain('状態 1:未陳列 2:未陳列 3:未陳列 4:未陳列');
    expect(r.logs.join('\n')).toContain('入れなかったアイテム: 1(未陳列),2(未陳列)');
  });

  it('お店の商品名の書き方が違っても、枠のボタンの種類IDで見つける', async () => {
    const r = rig((u) => {
      if (u === `${ORIGIN}/`) return html(listing(card('a039', 'Mellojoy - SUSHI special', SUSHI)));
      throw new Error(`想定外の通信: ${u}`);
    });
    const res = await runFastItems(catProduct([{ keyword: '極み・鮨', detail: [], quantity: 1, variantId: SUSHI }]), SALE, POLICY, r.deps);
    expect(res).toMatchObject({ status: 'direct', url: `${ORIGIN}/cart/${SUSHI}:1` });
  });

  it('1つだけ選んだときも、同じ通信の数・同じ方法(一覧1回で、チェックアウトのリンク)', async () => {
    const r = rig((u) => {
      if (u === `${ORIGIN}/`) return html(listing(card('ginger', 'クリスマスジンジャーブレッドシリーズ【Z094】', GINGER)));
      throw new Error(`想定外の通信: ${u}`);
    });
    const res = await runFastItems(catProduct([FOUR![3]!]), SALE, POLICY, r.deps);
    expect(res).toMatchObject({ status: 'direct', url: `${ORIGIN}/cart/${GINGER}:3` });
    expect(r.calls).toEqual(['/']);
  });

  it('同じ商品で、選んだ種類だけが売り切れなら、その種類は入れない(別の種類に替えない)', async () => {
    const r = rig((u) => {
      if (u === `${ORIGIN}/`) return html(listing(card('souffle', SOUFFLE_TITLE, PLAIN)));
      if (u.endsWith('/products/souffle.js')) return souffleJs(true, false);
      throw new Error(`想定外の通信: ${u}`);
    });
    const res = await runFastItems(catProduct([FOUR![1]!, FOUR![3]!]), SALE, { ...POLICY, windowMs: 1000 }, r.deps);
    // 贅沢スフレ(シーソルト)は売り切れ・ジンジャーは一覧に無い → 買えるものが無いので進まない(プレーンに替えない)
    expect(res.status).toBe('timeout');
  });

  it('v1.6.1: 一覧に出ているが在庫を読めない(枠のボタンが無く、商品データも読めない)ものは「在庫不明」。売り切れ・未陳列と分けて残す', async () => {
    const r = rig((u) => {
      if (u === `${ORIGIN}/`) return html(`<ul>${OLD}<li class="card"><a href="/products/sushi">極み・鮨【A039】</a></li>${card('ginger', 'ジンジャーブレッド【Z094】', GINGER, false)}</ul>`);
      if (u.endsWith('/products/sushi.js')) return new Response('', { status: 404 });
      throw new Error(`想定外の通信: ${u}`);
    });
    const res = await runFastItems(catProduct([FOUR![2]!, FOUR![3]!, FOUR![0]!]), SALE, { ...POLICY, windowMs: 7000 }, r.deps);
    expect(res.status).toBe('timeout');
    expect(r.logs.join('\n')).toContain('状態 1:在庫不明 2:売り切れ 3:未陳列');
  });

  it('アクセス制限(429)になったら、避けずに止まる', async () => {
    const r = rig(() => new Response('', { status: 429 }));
    const res = await runFastItems(catProduct(FOUR), SALE, POLICY, r.deps);
    expect(res).toMatchObject({ status: 'stopped', code: 'access_restricted' });
    expect(r.calls).toEqual(['/']);
  });

  it('v1.6.1: お店の判定 — チェックアウトの待機列(/checkouts/…/throttle)は「順番待ち」、ふつうのチェックアウトは「支払い画面」', () => {
    const kind = (path: string) => MellojoyAdapter.parse(new DOMParser().parseFromString('<p>x</p>', 'text/html'), new URL(`${ORIGIN}${path}`)).kind;
    expect(kind('/checkouts/cn/hWNJxWN6vziPNUpHbqc6ubw1/ja-jp/throttle')).toBe('queue');
    expect(kind('/throttle/queue')).toBe('queue');
    expect(kind('/checkouts/cn/hWNJxWN6vziPNUpHbqc6ubw1/ja-jp')).toBe('payment');
    expect(kind('/checkouts/cn/abc/ja-jp?step=payment')).toBe('payment');
  });

  it('順番待ち・確認の画面(throttle / challenge)に飛ばされたら止まる', async () => {
    const r = rig(() => {
      const res = html('<p>順番待ち</p>');
      Object.defineProperty(res, 'redirected', { value: true });
      Object.defineProperty(res, 'url', { value: `${ORIGIN}/throttle/queue` });
      return res;
    });
    const res = await runFastItems(catProduct(FOUR), SALE, POLICY, r.deps);
    expect(res).toMatchObject({ status: 'stopped', code: 'access_restricted' });
  });

  it('通信の失敗(売り切れとは別): 読み直して続け、5回続けば止まる。読めたら進む', async () => {
    const ok = rig((u, n) => {
      if (n <= 2) throw new TypeError('Load failed');
      return html(listing(card('ginger', 'ジンジャーブレッド【Z094】', GINGER)));
    });
    expect(await runFastItems(catProduct([FOUR![3]!]), SALE, POLICY, ok.deps)).toMatchObject({ status: 'direct' });
    expect(ok.logs.join('\n')).toContain('通信の失敗(2回目)');
    const ng = rig(() => {
      throw new TypeError('Load failed');
    });
    expect(await runFastItems(catProduct(FOUR), SALE, POLICY, ng.deps)).toMatchObject({ status: 'failed', reason: '通信が続けて失敗しました' });
  });
});

describe('カタログの商品: Controller(販売開始と同時にカートリンクを開かない・v1.6.0)', () => {
  beforeEach(() => {
    resetMellojoyState();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(SALE + 100);
  });
  afterEach(() => vi.useRealTimers());

  async function setup(product: Product, route: (u: string, n: number) => Response, saleAt = SALE) {
    const ctx = makeService();
    await ctx.store.setProduct(product);
    await ctx.store.setSettings({ ...DEFAULT_SETTINGS, autoPurchase: true });
    await ctx.service.handle({ t: 'start', mode: 'live' });
    await ctx.store.patchRun({ lastSaleAt: saleAt });
    document.documentElement.innerHTML = `<head></head><body>${listing()}</body>`;
    const m = new Map<string, string>();
    const navigate = vi.fn();
    let n = 0;
    const f = vi.fn(async (u: string) => {
      const x = u.replace(/[?&]_sa=\d+/, '').replace(/\?section_id=[^&]*/, '');
      if (x.endsWith('/cart.js')) return json({ items: [] });
      if (x === `${ORIGIN}/`) n++;
      return route(x, n);
    });
    const controller = new Controller({ adapter: MellojoyAdapter, doc: document, href: () => `${ORIGIN}/`, bridge: bridgeFor(ctx.service), navigate, pollMs: 0, storage: { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) }, fetch: f });
    return { ...ctx, controller, navigate, f, lists: () => f.mock.calls.filter((c) => String(c[0]).replace(/[?&]_sa=\d+/, '').replace(/\?section_id=[^&]*/, '') === `${ORIGIN}/`).length };
  }

  it('販売開始の時刻ちょうど(12:00:00)に始まったときは、12:00:06 まで一覧を読まない。そこから0.4秒ごと', async () => {
    const ON = new Date('2026-12-05T03:00:00Z').getTime();
    vi.setSystemTime(ON + 50);
    const s = await setup(catProduct([FOUR![3]!]), (u) => (u === `${ORIGIN}/` ? html(listing()) : new Response('', { status: 404 })), ON);
    await s.controller.start();
    await vi.advanceTimersByTimeAsync(5800);
    expect(s.lists()).toBe(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(s.lists()).toBeGreaterThanOrEqual(2);
    expect(s.lists()).toBeLessThanOrEqual(3);
    expect((await s.store.getLogs()).map((l) => l.event).join('\n')).toContain('販売開始の6秒後から');
    s.controller.stop();
  });

  it('止まったあとに開始し直したとき(販売開始の記録がちょうどの分でない)は、6秒待たずにすぐ読む', async () => {
    const s = await setup(catProduct([FOUR![3]!]), (u) => (u === `${ORIGIN}/` ? html(listing()) : new Response('', { status: 404 })));
    await s.controller.start();
    await vi.advanceTimersByTimeAsync(300);
    expect(s.lists()).toBeGreaterThanOrEqual(1);
    s.controller.stop();
  });

  it('一覧に出るまでは、カートリンクを開かない。出たら、選んだ4つのうち買えるものを1つのリンクで開く', async () => {
    const s = await setup(catProduct(FOUR), (u, n) => {
      if (u === `${ORIGIN}/`) return html(n < 5 ? listing() : listing(card('souffle', SOUFFLE_TITLE, PLAIN), card('sushi', '極み・鮨【A039】', SUSHI), card('ginger', 'ジンジャーブレッド【Z094】', GINGER)));
      if (u.endsWith('/products/souffle.js')) return souffleJs(true, true);
      return new Response('', { status: 404 });
    });
    await s.controller.start();
    await vi.advanceTimersByTimeAsync(400);
    expect(s.navigate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3000);
    expect(s.navigate).toHaveBeenCalledTimes(1);
    expect(s.navigate).toHaveBeenCalledWith(`${ORIGIN}/cart/${PLAIN}:2,${SALT}:1,${SUSHI}:1,${GINGER}:3`);
    s.controller.stop();
  });

  it('v1.6.1: カートリンクのあと、チェックアウトの待機列に着いたら「順番待ち」と記録・通知し、「支払い画面へ引き渡し」にはしない', async () => {
    const s = await setup(catProduct([FOUR![3]!]), () => new Response('', { status: 404 }));
    await s.store.setFlow({ ...(await s.store.getFlow())!, cartAttempted: true, step: 'carted', detectedAt: SALE + 50 });
    document.documentElement.innerHTML = '<head></head><body><p>ただいま混み合っています</p></body>';
    const c = new Controller({ adapter: MellojoyAdapter, doc: document, href: () => `${ORIGIN}/checkouts/cn/abc/ja-jp/throttle`, bridge: bridgeFor(s.service), navigate: s.navigate, pollMs: 0, storage: { getItem: () => null, setItem: () => undefined }, fetch: s.f });
    await c.start();
    await vi.advanceTimersByTimeAsync(300);
    const logs = (await s.store.getLogs()).map((l) => l.event).join('\n');
    expect(logs).toContain('順番待ちの画面(待機列。決済の画面ではありません)に到達');
    expect(logs).not.toContain('支払い画面へ引き渡し');
    expect(logs).not.toContain('チェックアウト画面に到達');
    expect((await s.store.getFlow())?.step).toBe('queued');
    c.stop();
  });

  it('止まったあとに開始し直したときは、「販売開始から」が開始し直した時刻からだと、ログに書く', async () => {
    const s = await setup(catProduct([FOUR![3]!]), (u) => (u === `${ORIGIN}/` ? html(listing()) : new Response('', { status: 404 })));
    await s.controller.start();
    await vi.advanceTimersByTimeAsync(300);
    expect((await s.store.getLogs()).map((l) => l.event).join('\n')).toContain('開始し直し: このあとの「販売開始から」は、開始し直した時刻(12:00:30)からの時間です');
    s.controller.stop();
  });

  it('カタログの商品が1つでも、同じ方法(12時ちょうどにはカートリンクを開かない)', async () => {
    const s = await setup(catProduct([FOUR![3]!]), (u, n) => {
      if (u === `${ORIGIN}/`) return html(n < 3 ? listing() : listing(card('ginger', 'ジンジャーブレッド【Z094】', GINGER)));
      return new Response('', { status: 404 });
    });
    await s.controller.start();
    await vi.advanceTimersByTimeAsync(200);
    expect(s.navigate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3000);
    expect(s.navigate).toHaveBeenCalledWith(`${ORIGIN}/cart/${GINGER}:3`);
    s.controller.stop();
  });
});
