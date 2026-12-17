// @vitest-environment jsdom
// v1.6.3: 複数のアイテムは、カートに入れてからチェックアウトへ。順番待ち(待機列)の画面では、並んだまま残りのアイテムをカートに足す。
// 模擬の通信だけで確かめる(本物のお店には接続しない)。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChiikawaAdapter } from '../../src/adapters/chiikawa';
import { FAST_POLICY as MJ_FAST, MellojoyAdapter, RELOAD_POLICY, resetMellojoyState } from '../../src/adapters/mellojoy';
import { Controller, type Bridge } from '../../src/content/controller';
import { runFastItems, type ItemsOpts } from '../../src/content/fastitems';
import type { FastDeps } from '../../src/content/fastpath';
import { DEFAULT_SETTINGS } from '../../src/core/defaults';
import type { Product } from '../../src/types';
import type { CtxResponse } from '../../src/types/messages';
import { makeService } from './helpers';

const ORIGIN = 'https://www.mellojoyjapan.com';
// ちょうどの分から30秒ずらす(Controller は確認を遅らせない)
const SALE = new Date('2026-12-18T03:00:30Z').getTime();
const A = 1001; // 1つ目のアイテム(タロ芋スフレ)
const B = 1002; // 2つ目(極み・鮨)
const C = 1003; // 3つ目(バター。遅れて一覧に出る)
const FOREIGN = 9999; // 登録していない商品
const QUEUE_URL = `${ORIGIN}/checkouts/cn/abc/ja-jp/throttle`;

const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
const html = (b: string) => new Response(b, { status: 200, headers: { 'Content-Type': 'text/html' } });
const card = (h: string, title: string, id: number, enabled = true) =>
  `<li class="card"><a href="/products/${h}">${title}</a><form action="/cart/add" method="post"><input type="hidden" name="id" value="${id}"><button type="submit" name="add"${enabled ? '' : ' disabled'}>カートに追加</button></form></li>`;
const OLD = card('stocking', 'クリスマス ストッキング【Z095】', 111);
const listing = (...cards: string[]) => `<ul>${[OLD, ...cards].join('')}</ul>`;
const CARD_A = card('taro', 'ムースクリーム——タロ芋スフレ【Z072-12】', A);
const CARD_B = card('sushi', 'ムースクリーム - メロジョイ極み・鮨【A039】', B);
const CARD_C = card('butter', 'もちもちもち -バター【Z002】', C);
const cartOf = (...rows: [number, number][]) => json({ items: rows.map(([id, q]) => ({ variant_id: id, quantity: q })) });

const ITEMS: Product['items'] = [
  { keyword: 'タロ芋スフレ', detail: [], quantity: 2, variantId: A },
  { keyword: '極み・鮨', detail: [], quantity: 1, variantId: B },
  { keyword: 'バター', detail: [], quantity: 1, variantId: C },
];
const product = (items: Product['items'] = ITEMS): Product => ({
  id: 'p1',
  name: 'タロ芋スフレ ほか2件',
  url: `${ORIGIN}/`,
  quantity: items![0]!.quantity,
  maxPrice: null,
  enabled: true,
  titleKeyword: items![0]!.keyword,
  variantId: items![0]!.variantId!,
  items,
});

type Route = (url: string, init: RequestInit | undefined, n: number) => Response | Promise<Response>;
function rig(route: Route, canProceed?: () => Promise<boolean>) {
  let clock = SALE;
  const calls: { path: string; at: number; body?: unknown }[] = [];
  const logs: string[] = [];
  const attempts: boolean[] = [];
  let lists = 0;
  const deps: FastDeps = {
    fetch: async (url, init) => {
      const u = url.replace(/[?&]_sa=\d+/, '');
      calls.push({ path: u.replace(ORIGIN, ''), at: clock, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
      clock += 70;
      if (u === `${ORIGIN}/`) lists++;
      return route(u, init, lists);
    },
    now: () => clock,
    sleep: async (ms) => void (clock += ms),
    parseHtml: (h) => new DOMParser().parseFromString(h, 'text/html'),
    adapter: MellojoyAdapter,
    shouldContinue: () => true,
    markAttempt: async (a) => void attempts.push(a),
    log: (m) => void logs.push(m),
    directCheckout: true,
    bustCache: true,
    listingCard: true,
    ...(canProceed ? { canProceed } : {}),
  };
  return { deps, calls, logs, attempts, posts: () => calls.filter((c) => c.path === '/cart/update.js') };
}
const POLICY = { ...MJ_FAST, maxInFlight: 1, startDelayMs: 0 };
const QPOLICY = { windowMs: RELOAD_POLICY.windowMs, intervalMs: RELOAD_POLICY.intervalMs, maxInFlight: 1 };

describe('v1.6.3 複数のアイテム: 1つ目を1個だけ、カートのリンクで開く(cart)', () => {
  it('登録の1つ目を1個だけ、カートのリンクで開く(カートに入れる通信を待たない)。1つ目の残りと、2つ目以降は、あとで入れる', async () => {
    const r = rig((u) => {
      if (u === `${ORIGIN}/`) return html(listing(CARD_A, CARD_B));
      throw new Error(`想定外の通信: ${u}`);
    });
    const res = await runFastItems(product(), SALE, POLICY, r.deps, '高速', { mode: 'cart' });
    expect(res).toMatchObject({ status: 'direct', url: `${ORIGIN}/cart/${A}:1`, rows: [], partial: { 1: A } });
    expect(r.calls.map((c) => c.path)).toEqual(['/']);
    expect(r.attempts).toEqual([true]);
    expect(r.logs.join('\n')).toContain('1つ目を1個だけ、カートのリンクで開きます');
    expect(r.logs.join('\n')).toContain('あとで入れるアイテム: 1(残り1個),2,3');
  });

  it('1つ目がまだ買えないときは、登録の順で次に買えるアイテムを1個。個数が1のアイテムなら、それで入れ終わり', async () => {
    const r = rig((u) => (u === `${ORIGIN}/` ? html(listing(CARD_B)) : new Response('', { status: 404 })));
    const res = await runFastItems(product(), SALE, POLICY, r.deps, '高速', { mode: 'cart' });
    expect(res).toMatchObject({ status: 'direct', url: `${ORIGIN}/cart/${B}:1`, rows: [2], partial: {}, doneQty: { [B]: 1 } });
    expect(r.posts()).toHaveLength(0);
  });

  it('一覧を読むときにアクセス制限(429)になったら、避けずに止まる', async () => {
    const r = rig(() => new Response('', { status: 429 }));
    expect(await runFastItems(product(), SALE, POLICY, r.deps, '高速', { mode: 'cart' })).toMatchObject({ status: 'stopped', code: 'access_restricted' });
  });

  it('指定しなければ、これまでどおり、買えるものを全部・指定の個数でカートのリンク(link)', async () => {
    const r = rig((u) => (u === `${ORIGIN}/` ? html(listing(CARD_A, CARD_B)) : new Response('', { status: 404 })));
    expect(await runFastItems(product(), SALE, POLICY, r.deps)).toMatchObject({ status: 'direct', url: `${ORIGIN}/cart/${A}:2,${B}:1` });
    expect(r.posts()).toHaveLength(0);
  });
});

describe('v1.6.3 順番待ちの間に、残りのアイテムを入れる(queue)', () => {
  /** 1つ目を1個だけ入れたあと(1つ目の残り1個・2つ目・3つ目が、まだ) */
  const afterFirst = (extra: Partial<ItemsOpts> = {}): ItemsOpts => ({ mode: 'queue', skipRows: [], addedQty: {}, doneQty: {}, partial: { 1: A }, ...extra });

  it('全部(1つ目の残りも)買える状態になるまで待ち、そろったら1回でまとめて入れる(1つ目は合計の個数にする)。約2秒おき', async () => {
    const added: number[][] = [];
    const r = rig((u, _i, n) => {
      if (u === `${ORIGIN}/`) return html(n < 3 ? listing(CARD_A, CARD_B) : listing(CARD_A, CARD_B, CARD_C));
      if (u.endsWith('/cart/update.js')) return cartOf([A, 2], [B, 1], [C, 1]);
      throw new Error(`想定外の通信: ${u}`);
    });
    const res = await runFastItems(product(), SALE, QPOLICY, r.deps, '順番待ちの間', afterFirst({ onAdded: (rows) => void added.push(rows) }));
    expect(res).toMatchObject({ status: 'added', rows: [1, 2, 3] });
    expect(r.posts().map((p) => p.body)).toEqual([{ updates: { [A]: 2, [B]: 1, [C]: 1 } }]);
    const lists = r.calls.filter((c) => c.path === '/');
    expect(lists).toHaveLength(3);
    expect(lists[1]!.at - lists[0]!.at).toBeGreaterThanOrEqual(2000);
    expect(added).toEqual([[1, 2, 3]]);
    expect(r.attempts).toEqual([]);
  });

  it('2分の最後の確認でもそろわなければ、そのとき入れられる分だけ入れる', async () => {
    const r = rig((u) => (u === `${ORIGIN}/` ? html(listing(CARD_A, CARD_B)) : cartOf([A, 2], [B, 1])));
    const res = await runFastItems(product(), SALE, QPOLICY, r.deps, '順番待ちの間', afterFirst());
    expect(res).toMatchObject({ status: 'added', rows: [1, 2] });
    expect(r.posts().map((p) => p.body)).toEqual([{ updates: { [A]: 2, [B]: 1 } }]);
    expect(r.posts()[0]!.at - SALE).toBeGreaterThanOrEqual(QPOLICY.windowMs - QPOLICY.intervalMs);
    expect(r.logs.join('\n')).toContain('そろわないため、いま入れられる分だけ入れます');
  });

  it('3つ目だけが残っているとき: 出たら入れる。同じアイテムが3回続けて入らなかったら(422)、あきらめる', async () => {
    let dropped: number[] = [];
    const r = rig((u) => (u === `${ORIGIN}/` ? html(listing(CARD_A, CARD_B, CARD_C)) : json({ description: '在庫切れ' }, 422)));
    const res = await runFastItems(product(), SALE, QPOLICY, r.deps, '順番待ちの間', { mode: 'queue', skipRows: [1, 2], addedQty: { [A]: 2, [B]: 1 }, doneQty: { [A]: 2, [B]: 1 }, onAdded: (_r, _q, d) => void (dropped = d) });
    expect(res).toMatchObject({ status: 'failed' });
    expect(r.posts()).toHaveLength(3);
    expect(r.posts()[0]!.body).toEqual({ updates: { [C]: 1 } });
    expect(dropped).toEqual([3]);
  });

  it('カートに登録していない商品があったら、開き直さない(結果は failed)', async () => {
    const r = rig((u) => (u === `${ORIGIN}/` ? html(listing(CARD_A, CARD_B, CARD_C)) : cartOf([A, 2], [B, 1], [C, 1], [FOREIGN, 1])));
    const res = await runFastItems(product(), SALE, QPOLICY, r.deps, '順番待ちの間', afterFirst());
    expect(res).toMatchObject({ status: 'failed', reason: expect.stringContaining('登録していない商品') });
    expect(r.posts()).toHaveLength(1);
  });

  it('アクセス制限(429)になったら、入れるのをやめる', async () => {
    const r = rig(() => new Response('', { status: 429 }));
    expect(await runFastItems(product(), SALE, QPOLICY, r.deps, '順番待ちの間', afterFirst())).toMatchObject({ status: 'stopped', code: 'access_restricted' });
  });

  it('順番待ちの画面ではなくなったら(canProceed が false)、入れない', async () => {
    const r = rig((u) => (u === `${ORIGIN}/` ? html(listing(CARD_A, CARD_B, CARD_C)) : cartOf([A, 2], [B, 1], [C, 1])), async () => false);
    expect(await runFastItems(product(), SALE, QPOLICY, r.deps, '順番待ちの間', afterFirst())).toMatchObject({ status: 'failed' });
    expect(r.posts()).toHaveLength(0);
  });

  it('2分の間、何も買える状態にならなければ、入れずに終わる。読み込みは約2秒に1回', async () => {
    const r = rig((u) => (u === `${ORIGIN}/` ? html(listing()) : cartOf()));
    const res = await runFastItems(product(), SALE, QPOLICY, r.deps, '順番待ちの間', afterFirst());
    expect(res.status).toBe('timeout');
    expect(r.posts()).toHaveLength(0);
    const lists = r.calls.filter((c) => c.path === '/').length;
    expect(lists).toBeGreaterThanOrEqual(55);
    expect(lists).toBeLessThanOrEqual(61);
  });
});

// ------------------------------------------------------------------ Controller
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

describe('v1.6.3 Controller: 1つ目を1個でチェックアウト → 順番待ちの間に残りを入れて開き直す', () => {
  beforeEach(() => {
    resetMellojoyState();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(SALE + 100);
  });
  afterEach(() => {
    vi.useRealTimers();
    document.documentElement.innerHTML = '<head></head><body></body>';
  });

  /** お店の模擬: 一覧に出ている枠と、カートの中身(update.js は「この数にする」) */
  async function setup(opt: { shown: () => string[]; limited?: () => boolean; startCart?: [number, number][] }) {
    const ctx = makeService();
    await ctx.store.setProduct(product());
    await ctx.store.setSettings({ ...DEFAULT_SETTINGS, autoPurchase: true });
    await ctx.service.handle({ t: 'start', mode: 'live' });
    await ctx.store.patchRun({ lastSaleAt: SALE });
    document.documentElement.innerHTML = `<head></head><body>${listing()}</body>`;
    const m = new Map<string, string>();
    const storage = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
    const navigate = vi.fn();
    const cart = new Map<number, number>(opt.startCart ?? []);
    let lists = 0;
    const posts: unknown[] = [];
    const f = vi.fn(async (u: string, init?: RequestInit) => {
      const x = u.replace(/[?&]_sa=\d+/, '').replace(/\?section_id=[^&]*/, '');
      if (opt.limited?.()) return new Response('', { status: 429 });
      if (x === `${ORIGIN}/`) {
        lists++;
        return html(listing(...opt.shown()));
      }
      if (x.endsWith('/cart/update.js')) {
        const body = JSON.parse(String(init?.body)) as { updates: Record<string, number> };
        posts.push(body);
        for (const [k, v] of Object.entries(body.updates)) cart.set(Number(k), v);
        return cartOf(...[...cart.entries()].filter(([, q]) => q > 0));
      }
      if (x.endsWith('/cart.js')) return cartOf(...cart.entries());
      return new Response('', { status: 404 });
    });
    const at = (href: string) => new Controller({ adapter: MellojoyAdapter, doc: document, href: () => href, bridge: bridgeFor(ctx.service), navigate, pollMs: 0, storage, fetch: f });
    return { ...ctx, at, navigate, f, posts, cart, lists: () => lists };
  }
  const events = async (s: Awaited<ReturnType<typeof setup>>) => (await s.store.getLogs()).map((l) => l.event).join('\n');
  const queuePage = () => void (document.documentElement.innerHTML = '<head></head><body><p>ただいま混み合っています</p></body>');

  it('1つ目を1個だけ、カートのリンクで開く。順番待ちになったら、残り(1つ目の残り・2つ目・3つ目)が全部そろうのを待って、まとめて入れ、チェックアウトを開き直す', async () => {
    let shown = [CARD_A, CARD_B];
    const s = await setup({ shown: () => shown });
    const c1 = s.at(`${ORIGIN}/`);
    await c1.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(s.navigate).toHaveBeenCalledTimes(1);
    expect(s.navigate).toHaveBeenCalledWith(`${ORIGIN}/cart/${A}:1`);
    expect(s.posts).toEqual([]);
    c1.stop();

    queuePage();
    const c2 = s.at(QUEUE_URL);
    await c2.start();
    await vi.advanceTimersByTimeAsync(4500);
    expect(s.posts).toHaveLength(0); // 3つ目がまだ。そろうまで入れない
    shown = [CARD_A, CARD_B, CARD_C];
    await vi.advanceTimersByTimeAsync(4500);
    expect(s.posts).toEqual([{ updates: { [A]: 2, [B]: 1, [C]: 1 } }]);
    expect([...s.cart.entries()]).toEqual([[A, 2], [B, 1], [C, 1]]);
    expect(s.navigate).toHaveBeenCalledTimes(2);
    expect(s.navigate).toHaveBeenLastCalledWith(`${ORIGIN}/checkout`);
    const logs = await events(s);
    expect(logs).toContain('まだ入れていないアイテム(1つ目(残りの個数)・2つ目・3つ目)を約2秒おきに確かめ、全部買える状態になったら');
    expect(logs).toContain('1・2・3つ目をカートに入れました。チェックアウトを開き直します(登録したアイテムは、すべてカートに入れました)');
    expect((await s.store.getFlow())!.stopCode).toBeNull();
    c2.stop();

    // 開き直した先が、また順番待ちでも、全部入れたあとは読みに行かない
    const c3 = s.at(QUEUE_URL);
    await c3.start();
    const n = s.lists();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(s.lists()).toBe(n);
    expect(s.navigate).toHaveBeenCalledTimes(2);
    c3.stop();
  });

  it('順番待ちの画面が読み直されても続ける。アクセス制限(429)のあとは、読み直されても入れない。順番待ちは止めない', async () => {
    let limited = false;
    const s = await setup({ shown: () => [CARD_A, CARD_B], limited: () => limited });
    const c1 = s.at(`${ORIGIN}/`);
    await c1.start();
    await vi.advanceTimersByTimeAsync(1000);
    c1.stop();
    queuePage();
    const c2 = s.at(QUEUE_URL);
    await c2.start();
    await vi.advanceTimersByTimeAsync(3000);
    c2.stop();
    const c3 = s.at(QUEUE_URL);
    await c3.start();
    const before = s.lists();
    await vi.advanceTimersByTimeAsync(2500);
    expect(s.lists()).toBeGreaterThan(before);
    limited = true;
    await vi.advanceTimersByTimeAsync(3000);
    expect(await events(s)).toContain('残りのアイテムを足すのをやめました');
    expect((await s.store.getFlow())!.stopCode).toBeNull();
    c3.stop();
    const calls = s.f.mock.calls.length;
    const c4 = s.at(QUEUE_URL);
    await c4.start();
    await vi.advanceTimersByTimeAsync(5000);
    expect(s.f.mock.calls.length).toBe(calls);
    c4.stop();
  });

  it('順番待ちにならず支払い画面に着いたら、そのまま引き渡す(残りは入れない)。入れていないアイテムをログに残す', async () => {
    const s = await setup({ shown: () => [CARD_A, CARD_B, CARD_C] });
    const c1 = s.at(`${ORIGIN}/`);
    await c1.start();
    await vi.advanceTimersByTimeAsync(1000);
    c1.stop();
    document.documentElement.innerHTML = '<head></head><body><h1>お支払い</h1></body>';
    const c2 = s.at(`${ORIGIN}/checkouts/cn/abc/ja-jp`);
    await c2.start();
    await vi.advanceTimersByTimeAsync(3000);
    const logs = await events(s);
    expect(logs).toContain('支払い画面へ引き渡し');
    expect(logs).toContain('カートに入れていないアイテム: 1つ目(残りの個数)・2つ目・3つ目');
    expect(s.posts).toHaveLength(0);
    c2.stop();
  });

  it('順番待ちの間に入れたとき、カートに登録外の商品があったら、チェックアウトを開き直さず、入れるのをやめる', async () => {
    const s = await setup({ shown: () => [CARD_A, CARD_B, CARD_C], startCart: [[FOREIGN, 1]] });
    const c1 = s.at(`${ORIGIN}/`);
    await c1.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(s.navigate).toHaveBeenCalledWith(`${ORIGIN}/cart/${A}:1`);
    c1.stop();
    queuePage();
    const c2 = s.at(QUEUE_URL);
    await c2.start();
    await vi.advanceTimersByTimeAsync(5000);
    expect(s.posts).toHaveLength(1);
    expect(s.navigate).toHaveBeenCalledTimes(1);
    expect(await events(s)).toContain('登録していない商品があります。チェックアウトは開き直しません');
    c2.stop();
    // 読み直されても、もう入れない
    const c3 = s.at(QUEUE_URL);
    await c3.start();
    await vi.advanceTimersByTimeAsync(5000);
    expect(s.posts).toHaveLength(1);
    c3.stop();
  });

  it('ちいかわマーケット(この仕組みを使わないお店)は、これまでどおりカートのリンク', () => {
    expect(ChiikawaAdapter.queueAddItems).toBeFalsy();
    expect(MellojoyAdapter.queueAddItems).toBe(true);
  });
});
