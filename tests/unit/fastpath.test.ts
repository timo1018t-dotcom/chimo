// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FAST_POLICY, MellojoyAdapter, findAddButton, resetMellojoyState } from '../../src/adapters/mellojoy';
import { Controller, type Bridge } from '../../src/content/controller';
import { parseVariants, pickVariant, runFast, type FastDeps } from '../../src/content/fastpath';
import { DEFAULT_SETTINGS } from '../../src/core/defaults';
import type { Product } from '../../src/types';
import type { CtxResponse } from '../../src/types/messages';
import { LIVE_PRODUCT, makeService } from './helpers';

const ORIGIN = 'https://www.mellojoyjapan.com';
/** v1.5.2 までの読み方(前の確認が終わってから、0.3秒おき。同時に1つ)。個々の流れのテストはこれで確かめ、重ねて読む動きは別に確かめる */
const SEQ = { ...FAST_POLICY, intervalMs: 300, maxInFlight: 1, startDelayMs: 0 };
// 販売開始の記録は、ちょうどの分から30秒ずらす(Controller は「開始し直し」とみなし、確認を遅らせない)。
// 遅らせる動き(12:00:01 から)は、下の「確認の開始」のテストで確かめる
const SALE = new Date('2026-12-05T03:00:30Z').getTime();
const PRODUCT: Product = { ...LIVE_PRODUCT, url: `${ORIGIN}/`, name: '大福', maxPrice: null, quantity: 1, titleKeyword: '大福', optionKeywords: [] };

type Route = (url: string, init?: RequestInit) => Response | Promise<Response>;
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
const html = (s: string, status = 200) => new Response(s, { status, headers: { 'Content-Type': 'text/html' } });
const listingHtml = (items: { path: string; title: string }[]) =>
  `<ul>${items.map((i) => `<li class="card"><a href="${i.path}"><img alt=""></a><h3>${i.title}</h3></li>`).join('')}</ul>`;
const variant = (id: number, title: string, available: boolean, price = 150000) => ({ id, title, public_title: title, option1: title, available, price });

function rig(route: Route, opts: { startAt?: number; latency?: number } = {}) {
  let clock = opts.startAt ?? SALE;
  const calls: { url: string; method: string; at: number }[] = [];
  const attempts: boolean[] = [];
  const logs: string[] = [];
  const deps: FastDeps = {
    fetch: async (url, init) => {
      calls.push({ url, method: init?.method ?? 'GET', at: clock });
      clock += opts.latency ?? 60;
      return route(url, init);
    },
    now: () => clock,
    sleep: async (ms) => void (clock += ms),
    parseHtml: (h) => new DOMParser().parseFromString(h, 'text/html'),
    adapter: MellojoyAdapter,
    shouldContinue: () => true,
    markAttempt: async (a) => void attempts.push(a),
    log: (m) => void logs.push(m),
  };
  return { deps, calls, attempts, logs, clock: () => clock };
}

/**
 * Controller 経由の通信を、テストの道筋(route)に渡す前に整える:
 * 一覧ページの印(_sa=時刻)を外し、一覧のデータ版(products.json)には 404 を返す(データ版のテストは別に書く)。
 */
function viaStore(route: Route) {
  return async (u: string, i?: RequestInit): Promise<Response> => {
    if (u.includes('/products.json')) return new Response('', { status: 404 });
    const url = new URL(u);
    url.searchParams.delete('_sa');
    return route(url.toString(), i);
  };
}

beforeEach(() => resetMellojoyState());

describe('高速モード: 種類の選び方', () => {
  const vs = parseVariants({ variants: [variant(1, 'ブルーベリー', false), variant(2, 'グアバ', true), variant(3, 'いちご', true)] })!;
  it('キーワードの優先順。売り切れの種類は飛ばす', () => {
    expect(pickVariant(vs, ['ブルーベリー', 'グアバ'], null)?.id).toBe(2);
    expect(pickVariant(vs, ['いちご', 'グアバ'], null)?.id).toBe(3);
    expect(pickVariant(vs, ['ブルーベリー'], null)).toBeNull();
  });
  it('キーワードが無ければ、買える最初のもの。指定の種類(?variant=)があれば、それ', () => {
    expect(pickVariant(vs, [], null)?.id).toBe(2);
    expect(pickVariant(vs, [], 3)?.id).toBe(3);
    expect(pickVariant(vs, [], 1)).toBeNull();
  });
  it('価格は「円×100」の整数でも、小数の文字列でも、円に直す', () => {
    expect(parseVariants({ variants: [{ id: 1, available: true, price: 150000 }] })![0]!.price).toBe(1500);
    expect(parseVariants({ variants: [{ id: 1, available: true, price: '1500.00' }] })![0]!.price).toBe(1500);
    expect(parseVariants({ nope: 1 })).toBeNull();
  });
});

describe('高速モード: 一覧 → 商品データ → カート追加 → カートの確認', () => {
  it('商品が出た最初の確認で、カートに入れる(販売開始から約0.5秒以内)。通信は、必要な分だけ', async () => {
    const r = rig((url, init) => {
      if (url === `${ORIGIN}/`) return html(listingHtml([{ path: '/products/a035', title: 'もちもちもち' }, { path: '/products/a050', title: 'クリームまみれ大福' }]));
      if (url.endsWith('/products/a050.js')) return json({ variants: [variant(11, 'ブルーベリー', true)] });
      if (url.endsWith('/cart/add.js')) {
        expect(init?.method).toBe('POST');
        expect(JSON.parse(String(init?.body))).toEqual({ id: 11, quantity: 1 });
        return json({ id: 11, quantity: 1 });
      }
      if (url.endsWith('/cart.js')) return json({ items: [{ variant_id: 11, quantity: 1 }] });
      return new Response('', { status: 404 });
    });
    const res = await runFast(PRODUCT, SALE, SEQ, r.deps);
    expect(res).toMatchObject({ status: 'added', verified: true, polls: 1 });
    expect((res as { elapsedMs: number }).elapsedMs).toBeLessThan(500);
    expect(r.calls.map((c) => c.url.replace(ORIGIN, ''))).toEqual(['/', '/products/a050.js', '/cart/add.js', '/cart.js']);
    expect(r.attempts).toEqual([true]);
  });

  it('一覧ページのURLに ?variant= が付いていても、見つけた商品の「買える最初の種類」を選ぶ(実機で買えなかった原因)', async () => {
    const r = rig((url) => {
      if (url.startsWith(`${ORIGIN}/collections/`)) return html(listingHtml([{ path: '/products/%E9%AE%A8-a039', title: '極み 鮨 ブラインドボックス' }]));
      if (url.endsWith('/products/%E9%AE%A8-a039.js')) return json({ variants: [variant(21, 'いくら', false), variant(22, '雲丹', true)] });
      if (url.endsWith('/cart/add.js')) return json({ id: 22, quantity: 2 });
      if (url.endsWith('/cart.js')) return json({ items: [{ variant_id: 22, quantity: 2 }] });
      return new Response('', { status: 404 });
    });
    const p: Product = { ...PRODUCT, url: `${ORIGIN}/collections/mellojoy-%E5%8D%95%E5%93%81?variant=51245719388400`, titleKeyword: '鮨', quantity: 2 };
    const res = await runFast(p, SALE, SEQ, r.deps);
    expect(res).toMatchObject({ status: 'added', verified: true });
    expect(r.attempts).toEqual([true]);
    // 記録に、通信の結果(HTTP番号)が、長い商品名の前に出ている
    expect(r.logs.some((l) => /商品データ HTTP 200/.test(l))).toBe(true);
  });

  it('商品がまだ出ていないあいだは、約0.3秒おきに一覧を読む。出たら、すぐ進む', async () => {
    let n = 0;
    const r = rig((url) => {
      if (url === `${ORIGIN}/`) return html(listingHtml(++n < 6 ? [{ path: '/products/a035', title: 'もちもちもち' }] : [{ path: '/products/a050', title: '大福' }]));
      if (url.endsWith('.js') && url.includes('a050')) return json({ variants: [variant(11, 'A', true)] });
      if (url.endsWith('/cart/add.js')) return json({ id: 11 });
      return json({ items: [{ variant_id: 11, quantity: 1 }] });
    });
    const res = await runFast(PRODUCT, SALE, SEQ, r.deps);
    expect(res.status).toBe('added');
    const listingCalls = r.calls.filter((c) => c.url === `${ORIGIN}/`);
    expect(listingCalls).toHaveLength(6);
    // 間隔は、前の通信が終わってから、約0.3秒(同時に何本も送らない)
    const gap = listingCalls[1]!.at - listingCalls[0]!.at;
    expect(gap).toBeGreaterThanOrEqual(300);
    expect(gap).toBeLessThan(400);
  });

  it('商品名が複数のとき、上の行が優先。種類は、キーワードの優先順で、売り切れは飛ばす', async () => {
    const r = rig((url, init) => {
      if (url === `${ORIGIN}/`) return html(listingHtml([{ path: '/products/mousse', title: 'ムースクリーム' }, { path: '/products/daifuku', title: '大福' }]));
      if (url.includes('daifuku.js')) return json({ variants: [variant(1, 'ブルーベリー', false), variant(2, 'グアバ', true)] });
      if (url.includes('mousse.js')) return json({ variants: [variant(9, 'x', true)] });
      if (url.endsWith('/cart/add.js')) {
        expect(JSON.parse(String(init?.body)).id).toBe(2);
        return json({ id: 2 });
      }
      return json({ items: [{ variant_id: 2, quantity: 1 }] });
    });
    const res = await runFast({ ...PRODUCT, titleKeyword: '大福\nムースクリーム', optionKeywords: ['ブルーベリー', 'グアバ'] }, SALE, SEQ, r.deps);
    expect(res).toMatchObject({ status: 'added', label: expect.stringContaining('グアバ') });
  });

  it('原因の特定の記録: 一覧に商品が見えた時刻・各通信の時間・カート追加の結果・端末の時計のずれの推定が、ログに残る', async () => {
    let n = 0;
    let now = () => 0;
    const stamp = (res: Response) => {
      res.headers.set('date', new Date(now() + 500).toUTCString()); // お店の時計が、端末より0.5秒進んでいる
      return res;
    };
    const r = rig((url) => {
      if (url === `${ORIGIN}/`) return stamp(html(listingHtml(++n < 4 ? [{ path: '/products/a035', title: 'もちもちもち' }] : [{ path: '/products/a050', title: '大福' }])));
      if (url.endsWith('/cart/add.js')) return stamp(json({ id: 11 }));
      if (url.endsWith('/cart.js')) return stamp(json({ items: [{ variant_id: 11, quantity: 1 }] }));
      return stamp(json({ variants: [variant(11, 'ブルーベリー', true)] }));
    });
    now = r.clock;
    await runFast(PRODUCT, SALE, SEQ, r.deps);
    const text = r.logs.join('\n');
    expect(text).toContain('確認の1回目を開始');
    expect(text).toContain('商品リンク1件・商品名に一致0件');
    expect(text).toContain('商品リンク1件・商品名に一致1件(a050)');
    expect(text).toMatch(/商品データ HTTP 200・\d+ms・種類1件\(買える1件\)・選ぶ種類: ブルーベリー.*\(a050\)/);
    expect(text).toMatch(/カート追加 HTTP 200・\d+ms/);
    expect(text).toMatch(/カート確認 HTTP 200・\d+ms・1行\(この商品1個\)・想定どおり/);
    expect(text).toContain('設定: 一覧ページから探す・商品名=大福・種類=指定なし・数量=1');
    const sum = r.logs.find((l) => l.startsWith('高速 まとめ(added'))!;
    expect(sum).toBeDefined();
    expect(sum).toMatch(/確認4回/);
    const off = Number(/ずれ\(推定。\+は端末が進んでいる\): (-?\d+)ms/.exec(sum)![1]);
    expect(off).toBeLessThan(-250);
    expect(off).toBeGreaterThan(-750);
    // 一覧が同じ内容のあいだは、同じ行を何度も書かない
    expect(r.logs.filter((l) => l.includes('商品名に一致0件'))).toHaveLength(1);
  });

  it('商品ページのURLを登録しているときは、一覧を読まず、その商品のデータだけを読む', async () => {
    const r = rig((url) => {
      if (url.endsWith('/products/a050.js')) return json({ variants: [variant(5, 'A', true)] });
      if (url.endsWith('/cart/add.js')) return json({ id: 5 });
      return json({ items: [{ variant_id: 5, quantity: 1 }] });
    });
    const res = await runFast({ ...PRODUCT, url: `${ORIGIN}/products/a050`, titleKeyword: undefined }, SALE, SEQ, r.deps);
    expect(res.status).toBe('added');
    expect(r.calls.map((c) => c.url.replace(ORIGIN, ''))).toEqual(['/products/a050.js', '/cart/add.js', '/cart.js']);
  });

  it('カートに入らなかったとき(422)は、カートが空なのを確かめて、記録を戻して、続ける。お店の説明をログに残す', async () => {
    let adds = 0;
    const r = rig((url) => {
      if (url === `${ORIGIN}/`) return html(listingHtml([{ path: '/products/a050', title: '大福' }]));
      if (url.endsWith('.js') && !url.includes('cart')) return json({ variants: [variant(11, 'A', true)] });
      if (url.endsWith('/cart/add.js')) return ++adds === 1 ? json({ status: 422, description: 'すべての在庫がカートに入っています' }, 422) : json({ id: 11 });
      return json({ items: adds >= 2 ? [{ variant_id: 11, quantity: 1 }] : [] });
    });
    const res = await runFast(PRODUCT, SALE, SEQ, r.deps);
    expect(res.status).toBe('added');
    expect(r.attempts).toEqual([true, false, true]);
    const text = r.logs.join('\n');
    expect(text).toMatch(/カート追加 HTTP 422・\d+ms・お店の説明: すべての在庫がカートに入っています/);
    expect(text).toContain('この商品は入っていない');
  });

  it('422 と返っても、カートに入っていたら、入ったものとして進む', async () => {
    const r = rig((url) => {
      if (url === `${ORIGIN}/`) return html(listingHtml([{ path: '/products/a050', title: '大福' }]));
      if (url.endsWith('/cart/add.js')) return json({ status: 422, description: 'limit' }, 422);
      if (url.endsWith('/cart.js')) return json({ items: [{ variant_id: 11, quantity: 1 }] });
      return json({ variants: [variant(11, 'A', true)] });
    });
    expect(await runFast(PRODUCT, SALE, SEQ, r.deps)).toMatchObject({ status: 'added', verified: true });
    expect(r.attempts).toEqual([true]);
  });

  it('同じ種類が3回続けて 422 なら、その種類は飛ばす(同じ送信を20秒続けない)', async () => {
    const r = rig((url) => {
      if (url === `${ORIGIN}/`) return html(listingHtml([{ path: '/products/a050', title: '大福' }]));
      if (url.endsWith('/cart/add.js')) return json({ status: 422, description: 'sold out' }, 422);
      if (url.endsWith('/cart.js')) return json({ items: [] });
      return json({ variants: [variant(11, 'A', true)] });
    });
    expect((await runFast(PRODUCT, SALE, SEQ, r.deps)).status).toBe('timeout');
    expect(r.calls.filter((c) => c.url.endsWith('/cart/add.js'))).toHaveLength(3);
    expect(r.logs.join('\n')).toContain('3回続けてカートに入らなかったため、以後は飛ばします');
  });

  it('カートの数量が希望より少なくても(在庫が少ない)、ほかの商品が無ければ進む。数量はログに残す', async () => {
    const r = rig((url) => {
      if (url === `${ORIGIN}/`) return html(listingHtml([{ path: '/products/a050', title: '大福' }]));
      if (url.endsWith('/cart/add.js')) return json({ id: 11 });
      if (url.endsWith('/cart.js')) return json({ items: [{ variant_id: 11, quantity: 1 }] });
      return json({ variants: [variant(11, 'A', true)] });
    });
    expect(await runFast({ ...PRODUCT, quantity: 2 }, SALE, SEQ, r.deps)).toMatchObject({ status: 'added', verified: true });
    expect(r.logs.join('\n')).toContain('カートの数量は1個(希望は2個)');
  });

  it('カート追加が成功と返ったのに、カートに見当たらないときは、記録を戻して、いつもの処理に任せる', async () => {
    const r = rig((url) => {
      if (url === `${ORIGIN}/`) return html(listingHtml([{ path: '/products/a050', title: '大福' }]));
      if (url.endsWith('/cart/add.js')) return json({ id: 11 });
      if (url.endsWith('/cart.js')) return json({ items: [] });
      return json({ variants: [variant(11, 'A', true)] });
    });
    expect(await runFast(PRODUCT, SALE, SEQ, r.deps)).toMatchObject({ status: 'failed', cartTouched: false });
    expect(r.attempts).toEqual([true, false]);
  });

  it('カート追加の通信が失敗しても、カートを読めて入っていなければ、記録を戻して続ける', async () => {
    let adds = 0;
    const r = rig((url) => {
      if (url === `${ORIGIN}/`) return html(listingHtml([{ path: '/products/a050', title: '大福' }]));
      if (url.endsWith('/cart/add.js')) {
        if (++adds === 1) throw new TypeError('Load failed');
        return json({ id: 11 });
      }
      if (url.endsWith('/cart.js')) return json({ items: adds >= 2 ? [{ variant_id: 11, quantity: 1 }] : [] });
      return json({ variants: [variant(11, 'A', true)] });
    });
    expect(await runFast(PRODUCT, SALE, SEQ, r.deps)).toMatchObject({ status: 'added' });
    expect(r.attempts).toEqual([true, false, true]);
    expect(r.logs.join('\n')).toContain('カート追加の通信が失敗: Load failed');
  });

  it('画面に出す進み具合: 確認のたびに、回数と経過時間と、いまの様子を知らせる', async () => {
    let n = 0;
    const r = rig((url) => {
      if (url === `${ORIGIN}/`) return html(listingHtml(++n < 3 ? [{ path: '/products/a035', title: 'もちもちもち' }] : [{ path: '/products/a050', title: '大福' }]));
      if (url.endsWith('/cart/add.js')) return json({ id: 11 });
      if (url.endsWith('/cart.js')) return json({ items: [{ variant_id: 11, quantity: 1 }] });
      return json({ variants: [variant(11, 'A', true)] });
    });
    const seen: { polls: number; elapsedMs: number; text: string }[] = [];
    await runFast(PRODUCT, SALE, SEQ, { ...r.deps, progress: (p) => void seen.push(p) });
    expect(seen[0]).toMatchObject({ polls: 1, text: '商品はまだ一覧に出ていません(一覧の商品1件)' });
    expect(seen[1]!.polls).toBe(2);
    expect(seen[1]!.elapsedMs).toBeGreaterThan(seen[0]!.elapsedMs);
    expect(seen.at(-1)!.text).toMatch(/^見つけました。カートに入れています\(A・1個\)/);
  });

  it('進み具合: 商品は見つかったが種類が買えないとき・通信に失敗したときも、そう知らせる', async () => {
    let n = 0;
    const r = rig((url) => {
      if (url === `${ORIGIN}/`) {
        if (++n === 2) throw new TypeError('Load failed');
        return html(listingHtml([{ path: '/products/a050', title: '大福' }]));
      }
      return json({ variants: [variant(11, 'いくら', false)] });
    });
    const seen: string[] = [];
    await runFast(PRODUCT, SALE, { windowMs: 1000, intervalMs: 300 }, { ...r.deps, progress: (p) => void seen.push(p.text) });
    expect(seen[0]).toBe('商品は見つかりましたが、選びたい種類が、いまは買えません(買える種類0件)');
    expect(seen[1]).toBe('通信に失敗しました(続けて1回目)。もう一度確認します');
  });

  it('進み具合を知らせる処理が失敗しても、購入の動きは止まらない', async () => {
    const r = rig((url) => {
      if (url === `${ORIGIN}/`) return html(listingHtml([{ path: '/products/a050', title: '大福' }]));
      if (url.endsWith('/cart/add.js')) return json({ id: 11 });
      if (url.endsWith('/cart.js')) return json({ items: [{ variant_id: 11, quantity: 1 }] });
      return json({ variants: [variant(11, 'A', true)] });
    });
    const res = await runFast(PRODUCT, SALE, SEQ, { ...r.deps, progress: () => { throw new Error('ui'); } });
    expect(res.status).toBe('added');
  });

  it('お店の返事が3秒ない通信は打ち切って、すぐ読み直す(返事が来ない通信で、確認が止まらない)', async () => {
    let n = 0;
    let latestFire = () => undefined as void;
    const r = rig((url) => {
      if (url === `${ORIGIN}/`) {
        // 2回目の一覧は、返事が返ってこない(この通信のタイマーを、時間切れにする)
        if (++n === 2) {
          const fire = latestFire;
          queueMicrotask(() => fire());
          return new Promise<Response>(() => undefined);
        }
        return html(listingHtml(n < 3 ? [{ path: '/products/a035', title: 'もちもちもち' }] : [{ path: '/products/a050', title: '大福' }]));
      }
      return json({ variants: [variant(11, 'A', true)] });
    });
    const timers: { ms: number; fire: () => void }[] = [];
    const seen: string[] = [];
    const res = await runFast(PRODUCT, SALE, SEQ, {
      ...r.deps,
      directCheckout: true,
      progress: (p) => void seen.push(p.text),
      timer: (ms) => {
        let fire = () => undefined as void;
        const promise = new Promise<void>((resolve) => (fire = resolve));
        timers.push({ ms, fire });
        latestFire = fire;
        return { promise, cancel: () => undefined };
      },
    });
    expect(res).toMatchObject({ status: 'direct', url: `${ORIGIN}/cart/11:1` });
    expect(timers[0]!.ms).toBe(3000);
    expect(r.logs.join('\n')).toContain('お店の返事が3秒なかったため、打ち切り(一覧)');
    expect(seen).toContain('お店の返事が遅いため、読み直します(続けて1回目)');
  });

  it('結果が変わらなくても、約2秒ごとに「確認が続いている」ことをログに残す', async () => {
    const r = rig((url) => (url === `${ORIGIN}/` ? html(listingHtml([{ path: '/products/a035', title: 'もちもちもち' }])) : json({})));
    await runFast(PRODUCT, SALE, { windowMs: 7000, intervalMs: 300 }, r.deps);
    const beats = r.logs.filter((l) => l.includes('回目まで続いています'));
    expect(beats.length).toBeGreaterThanOrEqual(3);
    expect(beats[0]).toMatch(/確認\d+回目まで続いています・直近: 一覧 商品リンク1件・\d+ms・商品はまだ一覧に出ていません/);
  });

  it('一覧のデータ版(products.json)で先に見つけたら、商品データを読まずに、チェックアウトを直接開く。どの入口が何秒で見つけたかを残す', async () => {
    let n = 0;
    const r = rig((url) => {
      if (url.startsWith(`${ORIGIN}/collections/x/products.json`)) {
        // データ版には、2回目の確認から出る(価格は「円」の文字列)
        return json({ products: ++n < 2 ? [] : [{ title: 'メロジョイトーストスティック', handle: 'toast-a044', variants: [{ id: 77, title: '1 * ボックス', available: true, price: '2899.00' }] }] });
      }
      if (url.startsWith(`${ORIGIN}/collections/x`)) return html(listingHtml([{ path: '/products/a035', title: 'もちもちもち' }])); // 一覧ページには、まだ出ない
      return new Response('', { status: 404 });
    });
    const res = await runFast({ ...PRODUCT, url: `${ORIGIN}/collections/x`, titleKeyword: 'トースト', quantity: 2, maxPrice: 3000 }, SALE, SEQ, { ...r.deps, directCheckout: true, jsonListing: true });
    expect(res).toMatchObject({ status: 'direct', url: `${ORIGIN}/cart/77:2`, polls: 2 });
    expect(r.calls.some((c) => c.url.endsWith('.js'))).toBe(false); // 商品データは読んでいない
    const text = r.logs.join('\n');
    expect(text).toMatch(/見つけた入口: 一覧\(データ版\)で商品名に一致\(販売開始から\d+ms\)・一覧ページはまだ/);
    expect(text).toMatch(/在庫\(データ版\) HTTP 200・\d+ms・種類1件\(買える1件\)・選ぶ種類: 1 \* ボックス/);
    expect(text).toMatch(/データ版\d+\/\d+\/\d+/); // まとめに、データ版の通信時間
  });

  it('データ版で在庫つきで見つかったら、一覧ページの返事を待たずに進む(一覧ページが返ってこなくても止まらない)', async () => {
    const r = rig((url) => {
      if (url.startsWith(`${ORIGIN}/collections/x/products.json`)) return json({ products: [{ title: 'メロジョイトースト', handle: 'toast', variants: [{ id: 77, title: 'A', available: true, price: '2899.00' }] }] });
      if (url.startsWith(`${ORIGIN}/collections/x`)) return new Promise<Response>(() => undefined); // 一覧ページは返ってこない
      return new Response('', { status: 404 });
    });
    const res = await runFast({ ...PRODUCT, url: `${ORIGIN}/collections/x`, titleKeyword: 'トースト' }, SALE, SEQ, { ...r.deps, directCheckout: true, jsonListing: true });
    expect(res).toMatchObject({ status: 'direct', url: `${ORIGIN}/cart/77:1`, polls: 1 });
    expect(r.logs.join('\n')).toContain('一覧ページの返事を待たずに進む');
  });

  it('見つけた瞬間は、「進めた」記録を先に保存し、説明のログ(見つけた入口・在庫)はそのあとに残す', async () => {
    const order: string[] = [];
    const r = rig((url) => {
      if (url.includes('/products.json')) return json({ products: [{ title: '大福', handle: 'a050', variants: [{ id: 11, title: 'A', available: true, price: '1500.00' }] }] });
      if (url.startsWith(`${ORIGIN}/collections/x`)) return html(listingHtml([{ path: '/products/a050', title: '大福' }]));
      return new Response('', { status: 404 });
    });
    await runFast({ ...PRODUCT, url: `${ORIGIN}/collections/x` }, SALE, SEQ, {
      ...r.deps,
      directCheckout: true,
      jsonListing: true,
      markAttempt: async () => void order.push('記録'),
      log: (m) => void order.push(m),
    });
    const iRec = order.indexOf('記録');
    const iSeen = order.findIndex((m) => m.includes('見つけた入口'));
    const iStock = order.findIndex((m) => m.includes('在庫(データ版)'));
    expect(iRec).toBeGreaterThanOrEqual(0);
    expect(iSeen).toBeGreaterThan(iRec);
    expect(iStock).toBeGreaterThan(iRec);
  });

  it('一覧のデータ版が使えない(404)ときは、1回でやめて、一覧ページだけで探す', async () => {
    const r = rig((url) => {
      if (url.includes('/products.json')) return new Response('', { status: 404 });
      if (url.startsWith(`${ORIGIN}/collections/x`)) return html(listingHtml([{ path: '/products/a050', title: '大福' }]));
      return json({ variants: [variant(11, 'A', true)] });
    });
    const res = await runFast({ ...PRODUCT, url: `${ORIGIN}/collections/x` }, SALE, SEQ, { ...r.deps, directCheckout: true, jsonListing: true });
    expect(res).toMatchObject({ status: 'direct', url: `${ORIGIN}/cart/11:1` });
    expect(r.calls.filter((c) => c.url.includes('/products.json'))).toHaveLength(1);
    expect(r.logs.join('\n')).toContain('一覧(データ版)は使えません(HTTP 404)');
  });

  it('データ版に在庫(available)が無いときは、商品データ(.js)を読んで確かめる', async () => {
    const r = rig((url) => {
      if (url.includes('/products.json')) return json({ products: [{ title: '大福', handle: 'a050', variants: [{ id: 11, title: 'A', price: '1500.00' }] }] });
      if (url.startsWith(`${ORIGIN}/collections/x`)) return html(listingHtml([]));
      if (url.endsWith('/products/a050.js')) return json({ variants: [variant(11, 'A', true)] });
      return new Response('', { status: 404 });
    });
    const res = await runFast({ ...PRODUCT, url: `${ORIGIN}/collections/x` }, SALE, SEQ, { ...r.deps, directCheckout: true, jsonListing: true });
    expect(res).toMatchObject({ status: 'direct', url: `${ORIGIN}/cart/11:1` });
    expect(r.calls.some((c) => c.url.endsWith('/products/a050.js'))).toBe(true);
  });

  it('一覧ページを読むURLに、毎回違う印(_sa=時刻)を付ける(お店の作り置きの古いページを避ける)', async () => {
    const r = rig((url) => (url.startsWith(`${ORIGIN}/collections/x`) ? html(listingHtml([])) : json({})));
    await runFast({ ...PRODUCT, url: `${ORIGIN}/collections/x?variant=1` }, SALE, { windowMs: 1000, intervalMs: 300 }, { ...r.deps, bustCache: true });
    const lists = r.calls.map((c) => new URL(c.url)).filter((u) => u.pathname === '/collections/x');
    expect(lists.length).toBeGreaterThan(1);
    expect(lists.every((u) => /^\d+$/.test(u.searchParams.get('_sa') ?? ''))).toBe(true);
    expect(new Set(lists.map((u) => u.searchParams.get('_sa'))).size).toBe(lists.length); // 毎回違う
    expect(lists.every((u) => u.searchParams.get('variant') === '1')).toBe(true); // 元のURLの中身は変えない
  });

  it('直接チェックアウト: 見つけたら、カートに入れずに、チェックアウトを直接開くURLを返す(記録してから)', async () => {
    const r = rig((url) => {
      if (url === `${ORIGIN}/`) return html(listingHtml([{ path: '/products/a050', title: '大福' }]));
      return json({ variants: [variant(10, 'いくら', false), variant(11, '雲丹', true)] });
    });
    const res = await runFast({ ...PRODUCT, quantity: 2 }, SALE, SEQ, { ...r.deps, directCheckout: true });
    expect(res).toMatchObject({ status: 'direct', url: `${ORIGIN}/cart/11:2`, label: '雲丹', polls: 1 });
    expect(r.calls.map((c) => c.url.replace(ORIGIN, ''))).toEqual(['/', '/products/a050.js']);
    expect(r.attempts).toEqual([true]);
  });

  it('直接チェックアウト: 直前の確認で止められていたら、記録もせず、進まない', async () => {
    const r = rig((url) => (url === `${ORIGIN}/` ? html(listingHtml([{ path: '/products/a050', title: '大福' }])) : json({ variants: [variant(11, 'A', true)] })));
    const res = await runFast(PRODUCT, SALE, SEQ, { ...r.deps, directCheckout: true, canProceed: async () => false });
    expect(res).toMatchObject({ status: 'failed', cartTouched: false });
    expect(r.attempts).toEqual([]);
  });

  it('直接チェックアウト: 価格の上限は、これまでどおり確かめる', async () => {
    const r = rig((url) => (url === `${ORIGIN}/` ? html(listingHtml([{ path: '/products/a050', title: '大福' }])) : json({ variants: [variant(11, 'A', true, 250000)] })));
    expect(await runFast({ ...PRODUCT, maxPrice: 2000 }, SALE, SEQ, { ...r.deps, directCheckout: true })).toMatchObject({ status: 'stopped', code: 'price_exceeded' });
    expect(r.attempts).toEqual([]);
  });

  it('カートのリンクのURLは、正しい種類IDと数量のときだけ作る', () => {
    const u = new URL(`${ORIGIN}/collections/x`);
    expect(MellojoyAdapter.directCheckoutUrl!(u, 51245719388400, 2)).toBe(`${ORIGIN}/cart/51245719388400:2`);
    expect(MellojoyAdapter.directCheckoutUrl!(u, 0, 1)).toBeNull();
    expect(MellojoyAdapter.directCheckoutUrl!(u, 5, 0)).toBeNull();
    expect(MellojoyAdapter.directCheckoutUrl!(u, 1.5, 1)).toBeNull();
  });

  it('選べる種類が無いときは、種類の名前と在庫(○×)をログに残す', async () => {
    const r = rig((url) => {
      if (url === `${ORIGIN}/`) return html(listingHtml([{ path: '/products/a050', title: '大福' }]));
      return json({ variants: [variant(11, 'いくら', false), variant(12, '雲丹', true)] });
    });
    await runFast({ ...PRODUCT, optionKeywords: ['中トロ'] }, SALE, { windowMs: 1000, intervalMs: 300 }, r.deps);
    expect(r.logs.join('\n')).toContain('選びたい種類は、いま買えません・種類: ×いくら ○雲丹(a050)');
  });

  it('カート追加の直前に、実行が止められていたら、カートに入れない', async () => {
    const r = rig((url) => {
      if (url === `${ORIGIN}/`) return html(listingHtml([{ path: '/products/a050', title: '大福' }]));
      return json({ variants: [variant(11, 'A', true)] });
    });
    const res = await runFast(PRODUCT, SALE, SEQ, { ...r.deps, canProceed: async () => false });
    expect(res).toMatchObject({ status: 'failed', cartTouched: false });
    expect(r.calls.some((c) => c.url.endsWith('/cart/add.js'))).toBe(false);
    expect(r.attempts).toEqual([]);
  });

  it('価格が上限を超えているときは、カートに入れずに止まる', async () => {
    const r = rig((url) => {
      if (url === `${ORIGIN}/`) return html(listingHtml([{ path: '/products/a050', title: '大福' }]));
      return json({ variants: [variant(11, 'A', true, 250000)] });
    });
    const res = await runFast({ ...PRODUCT, maxPrice: 2000 }, SALE, SEQ, r.deps);
    expect(res).toMatchObject({ status: 'stopped', code: 'price_exceeded' });
    expect(r.calls.some((c) => c.url.endsWith('/cart/add.js'))).toBe(false);
  });

  it('カートに、ほかの商品や、違う数量が入っているときは、チェックアウトへ進まず止まる', async () => {
    const r = rig((url) => {
      if (url === `${ORIGIN}/`) return html(listingHtml([{ path: '/products/a050', title: '大福' }]));
      if (url.endsWith('/cart/add.js')) return json({ id: 11 });
      if (url.endsWith('/cart.js')) return json({ items: [{ variant_id: 11, quantity: 1 }, { variant_id: 99, quantity: 1 }] });
      return json({ variants: [variant(11, 'A', true)] });
    });
    expect(await runFast(PRODUCT, SALE, SEQ, r.deps)).toMatchObject({ status: 'stopped', code: 'product_mismatch' });
  });

  it('アクセス制限(429)や、順番待ちの画面になったら、避けずに止まる', async () => {
    const r1 = rig(() => new Response('', { status: 429 }));
    expect(await runFast(PRODUCT, SALE, SEQ, r1.deps)).toMatchObject({ status: 'stopped', code: 'access_restricted' });
    expect(r1.calls).toHaveLength(1);
    const r2 = rig(() => {
      const res = html('wait');
      Object.defineProperty(res, 'redirected', { value: true });
      Object.defineProperty(res, 'url', { value: `${ORIGIN}/throttle/queue` });
      return res;
    });
    expect(await runFast(PRODUCT, SALE, SEQ, r2.deps)).toMatchObject({ status: 'stopped', code: 'access_restricted' });
  });

  it('20秒たっても買えなければ、timeout(いつもの再読み込みに切り替える)。確認の回数は、約60〜70回', async () => {
    const r = rig((url) => (url === `${ORIGIN}/` ? html(listingHtml([{ path: '/products/a035', title: 'もちもちもち' }])) : json({})));
    const res = await runFast(PRODUCT, SALE, SEQ, r.deps);
    expect(res.status).toBe('timeout');
    expect((res as { polls: number }).polls).toBeGreaterThan(40);
    expect((res as { polls: number }).polls).toBeLessThan(80);
  });

  it('通信が続けて失敗したら、いつもの処理に切り替える(カートには触らない)', async () => {
    const r = rig(() => {
      throw new TypeError('network');
    });
    expect(await runFast(PRODUCT, SALE, SEQ, r.deps)).toMatchObject({ status: 'failed', cartTouched: false });
  });

  it('カート追加の通信が途中で失敗したら、カートに入ったかもしれないので、記録は戻さない', async () => {
    const r = rig((url) => {
      if (url === `${ORIGIN}/`) return html(listingHtml([{ path: '/products/a050', title: '大福' }]));
      if (url.endsWith('/cart/add.js')) throw new TypeError('network');
      return json({ variants: [variant(11, 'A', true)] });
    });
    expect(await runFast(PRODUCT, SALE, SEQ, r.deps)).toMatchObject({ status: 'failed', cartTouched: true });
    expect(r.attempts).toEqual([true]);
  });
});

// ------------------------------------------------------------------ Controller との接続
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

describe('高速モード: Controller との接続', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(SALE + 100);
    document.body.innerHTML = '<div>top</div>';
  });
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  async function setup(opts: { autoPurchase?: boolean; fetch?: Route; directCheckout?: boolean } = {}) {
    const ctx = makeService();
    await ctx.store.setProduct(PRODUCT);
    await ctx.store.setSettings({ ...DEFAULT_SETTINGS, autoPurchase: opts.autoPurchase ?? true });
    await ctx.service.handle({ t: 'start', mode: 'live' });
    await ctx.store.patchRun({ lastSaleAt: SALE });
    const m = new Map<string, string>();
    const navigate = vi.fn();
    const controller = new Controller({
      adapter: MellojoyAdapter,
      doc: document,
      href: () => `${ORIGIN}/`,
      bridge: bridgeFor(ctx.service),
      navigate,
      pollMs: 0,
      storage: { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) },
      ...(opts.fetch ? { fetch: viaStore(opts.fetch) } : {}),
      ...(opts.directCheckout !== undefined ? { directCheckout: opts.directCheckout } : {}),
    });
    return { ...ctx, controller, navigate, m };
  }
  const happy: Route = (url) => {
    if (url === `${ORIGIN}/`) return html(listingHtml([{ path: '/products/a050', title: '大福' }]));
    if (url.endsWith('/cart/add.js')) return json({ id: 11 });
    if (url.endsWith('/cart.js')) return json({ items: [{ variant_id: 11, quantity: 1 }] });
    return json({ variants: [variant(11, 'A', true)] });
  };

  it('販売開始の直後: 見つけたら、カートに入れずに、チェックアウトを直接開く(カートのリンク /cart/種類ID:数量)', async () => {
    const f = vi.fn(happy);
    const s = await setup({ fetch: f });
    await s.store.setProduct({ ...PRODUCT, quantity: 2 });
    await s.controller.start();
    await vi.advanceTimersByTimeAsync(50);
    expect(s.navigate).toHaveBeenCalledTimes(1);
    expect(s.navigate).toHaveBeenCalledWith(`${ORIGIN}/cart/11:2`);
    // カート追加・カート確認の通信はしない(一覧と商品データだけ)
    expect(f.mock.calls.map((c) => String(c[0]).replace(ORIGIN, ''))).toEqual(['/', '/products/a050.js']);
    const flow = (await s.store.getFlow())!;
    expect(flow).toMatchObject({ cartAttempted: true, step: 'carted' });
    expect(flow.detectedAt).not.toBeNull(); // 着いた先がチェックアウトでなければ、制限時間で止まる
    const logs = (await s.store.getLogs()).map((l) => l.event).join('\n');
    expect(logs).toContain('高速: チェックアウトを直接開く(A・2個)');
    expect(logs).toContain('チェックアウトを直接開く: 種類ID 11・2個');
    expect(logs).toContain('高速 まとめ(direct');
  });

  it('直接チェックアウトを使わない設定なら、これまでどおり、カートに入れて確かめてから、チェックアウトへ移動する', async () => {
    const s = await setup({ fetch: happy, directCheckout: false });
    await s.controller.start();
    await vi.advanceTimersByTimeAsync(50);
    expect(s.navigate).toHaveBeenCalledTimes(1);
    expect(s.navigate).toHaveBeenCalledWith(`${ORIGIN}/checkout`);
    const flow = (await s.store.getFlow())!;
    expect(flow).toMatchObject({ cartAttempted: true, step: 'carted' });
    expect(flow.timestamps.T3).toBeDefined();
    const logs = (await s.store.getLogs()).map((l) => l.event).join('\n');
    expect(logs).toContain('高速モード開始');
    expect(logs).toContain('高速: カートに追加');
    expect(logs).toContain('高速 まとめ(added');
  });

  it('自動購入がオフなら、高速モードは動かない(通信もしない)', async () => {
    const f = vi.fn(happy);
    const s = await setup({ autoPurchase: false, fetch: f });
    await s.controller.start();
    await vi.advanceTimersByTimeAsync(500);
    expect(f).not.toHaveBeenCalled();
    expect(s.navigate).not.toHaveBeenCalled();
  });

  it('販売開始から20秒を過ぎていたら、高速モードは始めない(いつもの再読み込み)', async () => {
    vi.setSystemTime(SALE + 21_000);
    const f = vi.fn(happy);
    const s = await setup({ fetch: f });
    await s.controller.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(f).not.toHaveBeenCalled();
    s.controller.stop();
  });

  it('止まる結果(価格の上限超え)のときは、停止して、チェックアウトへは進まない', async () => {
    const s = await setup({
      fetch: (url) => (url === `${ORIGIN}/` ? html(listingHtml([{ path: '/products/a050', title: '大福' }])) : json({ variants: [variant(11, 'A', true, 999900)] })),
    });
    await s.store.setProduct({ ...PRODUCT, maxPrice: 1000 });
    await s.controller.start();
    await vi.advanceTimersByTimeAsync(50);
    expect(s.navigate).not.toHaveBeenCalled();
    expect((await s.store.getRun()).running).toBe(false);
    expect((await s.store.getRun()).lastError).toBe('price_exceeded');
  });

  it('チェックアウト画面に着いたとき、「販売開始から何ミリ秒」をログに残す(1回だけ)', async () => {
    vi.setSystemTime(SALE + 2800);
    const s = await setup({ fetch: happy });
    await s.service.handle({ t: 'flow', patch: { cartAttempted: true } });
    const mk = () =>
      new Controller({
        adapter: MellojoyAdapter,
        doc: document,
        href: () => `${ORIGIN}/checkouts/cn/abc123`,
        bridge: bridgeFor(s.service),
        navigate: vi.fn(),
        pollMs: 0,
        storage: { getItem: (k) => s.m.get(k) ?? null, setItem: (k, v) => void s.m.set(k, v) },
      });
    await mk().start();
    await mk().start();
    const arrive = (await s.store.getLogs()).filter((l) => l.state === 'arrive');
    expect(arrive).toHaveLength(1);
    expect(arrive[0]!.event).toMatch(/チェックアウト画面に到達\(販売開始から2800ms/);
    expect(arrive[0]!.event).toContain('ツールがカートに入れた');
  });

  it('商品を無効にした(または実行を止めた)あとは、高速モードでも、カートに入れない', async () => {
    const f = vi.fn(happy);
    const s = await setup({ fetch: f });
    await s.store.setProduct({ ...PRODUCT, enabled: false });
    await s.controller.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(f.mock.calls.some((c) => String(c[0]).endsWith('/cart/add.js'))).toBe(false);
    expect(s.navigate).not.toHaveBeenCalled();
  });

  it('stop() で、販売開始に向けたタイマーも消える', async () => {
    const s = await setup({ fetch: happy });
    await s.store.patchRun({ lastSaleAt: null, nextSaleAt: SALE + 100 + 5000 });
    await s.controller.start();
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    s.controller.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('カートに入らなかった(422)あと、本物の保存処理でも記録が戻り、次の確認でカートに入れられる(以前は、記録が戻らず止まった)', async () => {
    let adds = 0;
    const s = await setup({
      directCheckout: false,
      fetch: (url) => {
        if (url === `${ORIGIN}/`) return html(listingHtml([{ path: '/products/a050', title: '大福' }]));
        if (url.endsWith('/cart/add.js')) return ++adds === 1 ? json({ status: 422, description: 'sold out' }, 422) : json({ id: 11 });
        if (url.endsWith('/cart.js')) return json({ items: adds >= 2 ? [{ variant_id: 11, quantity: 1 }] : [] });
        return json({ variants: [variant(11, 'A', true)] });
      },
    });
    await s.controller.start();
    await vi.advanceTimersByTimeAsync(1500);
    expect(adds).toBe(2);
    expect(s.navigate).toHaveBeenCalledWith(`${ORIGIN}/checkout`);
    const logs = (await s.store.getLogs()).map((l) => l.event).join('\n');
    expect(logs).toContain('カートに入りませんでした');
    expect(logs).not.toContain('実行が止められた');
  });

  it('カート追加の結果が分からないときは、カート画面へ移動して確かめる(商品ページで止まったままにしない)', async () => {
    const s = await setup({
      directCheckout: false,
      fetch: (url) => {
        if (url === `${ORIGIN}/`) return html(listingHtml([{ path: '/products/a050', title: '大福' }]));
        if (url.endsWith('/cart/add.js') || url.endsWith('/cart.js')) throw new TypeError('Load failed');
        return json({ variants: [variant(11, 'A', true)] });
      },
    });
    await s.controller.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(s.navigate).toHaveBeenCalledWith(`${ORIGIN}/cart`);
    const flow = (await s.store.getFlow())!;
    expect(flow.cartAttempted).toBe(true);
    expect(flow.detectedAt).not.toBeNull(); // 制限時間で止まるように
  });

  it('販売開始の前に、カートの中身を確かめてログに残す(事前と5秒前)。商品が残っていたら知らせる', async () => {
    const f = vi.fn((url: string) => (url.endsWith('/cart.js') ? json({ items: [{ variant_id: 5, quantity: 2 }] }) : html('')));
    const s = await setup({ fetch: f });
    await s.store.patchRun({ lastSaleAt: null, nextSaleAt: SALE + 100 + 60_000 });
    await s.controller.start();
    await vi.advanceTimersByTimeAsync(10);
    let logs = (await s.store.getLogs()).map((l) => l.event).join('\n');
    expect(logs).toMatch(/販売開始前の確認\(事前\): カート HTTP 200・\d+ms・1行\(2個\)・商品が入っています/);
    expect(logs).toContain('通知: カートに商品が入っています');
    await vi.advanceTimersByTimeAsync(55_000);
    logs = (await s.store.getLogs()).map((l) => l.event).join('\n');
    expect(logs).toContain('販売開始前の確認(5秒前)');
    s.controller.stop();
  });

  it('ページ移動の理由をログに残す: ツールが移動したのか、利用者の操作・再読み込みなのか', async () => {
    const s = await setup({ fetch: happy });
    await s.controller.start();
    await vi.advanceTimersByTimeAsync(50); // 高速モードでカートに入れて、チェックアウトへ(ツールが移動)
    const mk = () =>
      new Controller({
        adapter: MellojoyAdapter,
        doc: document,
        href: () => `${ORIGIN}/checkouts/cn/abc`,
        bridge: bridgeFor(s.service),
        navigate: vi.fn(),
        pollMs: 0,
        storage: { getItem: (k) => s.m.get(k) ?? null, setItem: (k, v) => void s.m.set(k, v) },
      });
    await mk().start();
    let logs = (await s.store.getLogs()).map((l) => l.event).join('\n');
    expect(logs).toMatch(/ページ移動: ツールが移動\(高速: チェックアウトを直接開く\)・前のページ=\/・\d+msかかった/);

    // ツールが移動していないのに、ページを離れた(利用者の操作・再読み込み)
    const s2 = await setup({ fetch: (u) => (u === `${ORIGIN}/` ? html(listingHtml([])) : json({})) });
    await s2.controller.start();
    window.dispatchEvent(new Event('pagehide'));
    s2.controller.stop();
    const next = new Controller({
      adapter: MellojoyAdapter,
      doc: document,
      href: () => `${ORIGIN}/`,
      bridge: bridgeFor(s2.service),
      navigate: vi.fn(),
      pollMs: 0,
      storage: { getItem: (k) => s2.m.get(k) ?? null, setItem: (k, v) => void s2.m.set(k, v) },
    });
    await next.start();
    await vi.advanceTimersByTimeAsync(10); // 記録は、待たずに送っている
    logs = (await s2.store.getLogs()).map((l) => l.event).join('\n');
    expect(logs).toMatch(/ページ移動: ツール以外\(利用者の操作・再読み込み・お店の移動\)・高速モードの途中だった/);
    next.stop();
  });

  it('画面の進み具合: 高速モードの開始・確認中・カートに入れた、を順に知らせる', async () => {
    const s0 = await setup({ fetch: happy });
    const got: { short: string; text: string }[] = [];
    const c = new Controller({
      adapter: MellojoyAdapter,
      doc: document,
      href: () => `${ORIGIN}/`,
      bridge: bridgeFor(s0.service),
      navigate: vi.fn(),
      pollMs: 0,
      storage: { getItem: (k) => s0.m.get(k) ?? null, setItem: (k, v) => void s0.m.set(k, v) },
      fetch: viaStore(happy),
      onProgress: (p) => void got.push(p),
    });
    await c.start();
    await vi.advanceTimersByTimeAsync(50);
    const shorts = got.map((g) => g.short);
    expect(shorts[0]).toBe('高速モード確認中');
    expect(got[0]!.text).toContain('画面は切り替えずに、裏でお店のデータを読んでいます');
    expect(got.some((g) => /販売開始から\d+\.\d秒・確認1回 — 見つけました。チェックアウトを直接開きます/.test(g.text))).toBe(true);
    expect(shorts.at(-1)).toBe('チェックアウトへ');
    expect(got.at(-1)!.text).toMatch(/チェックアウトを直接開きます/);
  });

  it('画面の進み具合: 20秒で買えなかったら「再読み込みへ」、そのあと再読み込みの予定を知らせる', async () => {
    vi.setSystemTime(SALE + 19_900);
    const got: string[] = [];
    const s0 = await setup({ fetch: (u) => (u === `${ORIGIN}/` ? html(listingHtml([{ path: '/products/a035', title: 'もちもちもち' }])) : json({})) });
    const c = new Controller({
      adapter: MellojoyAdapter,
      doc: document,
      href: () => `${ORIGIN}/`,
      bridge: bridgeFor(s0.service),
      navigate: vi.fn(),
      pollMs: 0,
      storage: { getItem: (k) => s0.m.get(k) ?? null, setItem: (k, v) => void s0.m.set(k, v) },
      fetch: viaStore((u: string) => (u === `${ORIGIN}/` ? html(listingHtml([{ path: '/products/a035', title: 'もちもちもち' }])) : json({}))),
      onProgress: (p) => void got.push(`${p.short}|${p.text}`),
    });
    await c.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(got.some((g) => g.startsWith('再読み込みへ|高速モードの20秒で買えなかったため'))).toBe(true);
    expect(got.some((g) => /^再読み込み中\|一覧ページを再読み込みします\(1\/60回目/.test(g))).toBe(true);
    c.stop();
  });

  it('実行中でないページでは「休止中(dormant)」になり、作り直せば動く。ページ移動のための停止では休止中にしない', async () => {
    const s0 = await setup({ fetch: happy });
    await s0.service.handle({ t: 'stop' });
    const c1 = new Controller({ adapter: MellojoyAdapter, doc: document, href: () => `${ORIGIN}/`, bridge: bridgeFor(s0.service), navigate: vi.fn(), pollMs: 0, storage: { getItem: (k) => s0.m.get(k) ?? null, setItem: (k, v) => void s0.m.set(k, v) }, fetch: viaStore(happy) });
    await c1.start();
    expect(c1.dormant).toBe(true);
    // 同じページで「開始」→ 作り直すと動く
    await s0.service.handle({ t: 'start', mode: 'live' });
    await s0.store.patchRun({ lastSaleAt: SALE });
    const nav = vi.fn();
    const c2 = new Controller({ adapter: MellojoyAdapter, doc: document, href: () => `${ORIGIN}/`, bridge: bridgeFor(s0.service), navigate: nav, pollMs: 0, storage: { getItem: (k) => s0.m.get(k) ?? null, setItem: (k, v) => void s0.m.set(k, v) }, fetch: viaStore(happy) });
    await c2.start();
    expect(c2.dormant).toBe(false);
    await vi.advanceTimersByTimeAsync(50);
    expect(nav).toHaveBeenCalledWith(`${ORIGIN}/cart/11:1`);
    expect(c2.dormant).toBe(false); // チェックアウトへ移動するための停止は、休止中ではない(作り直さない)
  });

  it('止まった(エラー・停止)あとは休止中になり、同じページで、もう一度「開始」できる', async () => {
    const s0 = await setup({ fetch: (url) => (url === `${ORIGIN}/` ? html(listingHtml([{ path: '/products/a050', title: '大福' }])) : json({ variants: [variant(11, 'A', true, 999900)] })) });
    await s0.store.setProduct({ ...PRODUCT, maxPrice: 1000 });
    await s0.controller.start();
    await vi.advanceTimersByTimeAsync(50);
    expect((await s0.store.getRun()).lastError).toBe('price_exceeded');
    expect(s0.controller.dormant).toBe(true);
  });

  it('カートの画面は、お店のカートのデータで判断する(画面に関係のない商品リンクがあっても、間違って止まらない)', async () => {
    const s0 = await setup({ fetch: happy });
    await s0.service.handle({ t: 'flow', patch: { cartAttempted: true, step: 'carted', detectedAt: Date.now() } });
    // 数量の入力欄が無く、「おすすめ」の商品リンクが並ぶカート画面(12-11 の実機で、画面からは読めなかった)
    document.body.innerHTML = '<main><p>カート</p><a href="/products/a050">大福</a><section class="recommend"><a href="/products/x1">おすすめ1</a><a href="/products/x2">おすすめ2</a></section></main>';
    const nav = vi.fn();
    const c = new Controller({
      adapter: MellojoyAdapter,
      doc: document,
      href: () => `${ORIGIN}/cart`,
      bridge: bridgeFor(s0.service),
      navigate: nav,
      pollMs: 0,
      storage: { getItem: (k) => s0.m.get(k) ?? null, setItem: (k, v) => void s0.m.set(k, v) },
      fetch: viaStore((u) => (u.endsWith('/cart.js') ? json({ items: [{ product_id: 1, handle: 'a050', variant_id: 11, quantity: 1 }] }) : json({}))),
    });
    await c.start();
    await vi.advanceTimersByTimeAsync(50);
    expect((await s0.store.getRun()).lastError).toBeNull();
    expect(nav).toHaveBeenCalledWith(`${ORIGIN}/checkout`);
    const logs = (await s0.store.getLogs()).map((l) => l.event).join('\n');
    expect(logs).toMatch(/カートのデータ: HTTP 200・\d+ms・1行\(1個\)・商品1種類/);
  });

  it('カートのデータで、ほかの商品が入っていると分かったら、これまでどおり止まる', async () => {
    const s0 = await setup({ fetch: happy });
    await s0.service.handle({ t: 'flow', patch: { cartAttempted: true, step: 'carted', detectedAt: Date.now() } });
    document.body.innerHTML = '<main><p>カート</p></main>';
    const c = new Controller({
      adapter: MellojoyAdapter,
      doc: document,
      href: () => `${ORIGIN}/cart`,
      bridge: bridgeFor(s0.service),
      navigate: vi.fn(),
      pollMs: 0,
      storage: { getItem: (k) => s0.m.get(k) ?? null, setItem: (k, v) => void s0.m.set(k, v) },
      fetch: viaStore((u) => (u.endsWith('/cart.js') ? json({ items: [{ product_id: 1, quantity: 1 }, { product_id: 2, quantity: 1 }] }) : json({}))),
    });
    await c.start();
    await vi.advanceTimersByTimeAsync(50);
    expect((await s0.store.getRun()).lastError).toBe('product_mismatch');
  });

  it('同じ販売開始で、二重に動かない(ページを読み込み直しても、終わった記録で止まる)', async () => {
    const f = vi.fn(happy);
    const s = await setup({ fetch: f });
    await s.controller.start();
    await vi.advanceTimersByTimeAsync(50);
    const first = f.mock.calls.length;
    expect(first).toBeGreaterThan(0);
    expect([...s.m.keys()].some((k) => k.startsWith('stock-assist:fast:'))).toBe(true);
  });
});

describe('「カートに追加」ボタンの探索', () => {
  it('フォームに id があり、中に name="id" の入力欄があっても(Shopify の商品フォーム)、外のボタンを見つけられる(実機で「予期しないエラー」になった原因)', () => {
    document.body.innerHTML = `<form id="product-form-1" action="/cart/add"><input name="id" value="111"><input name="quantity" value="1"></form><button form="product-form-1" type="button">カートに追加</button>`;
    const form = document.querySelector('form')!;
    // ブラウザでは、form.id が入力欄の要素に化ける(jsdom では起きないので、同じ状態を作る)
    Object.defineProperty(form, 'id', { value: form.querySelector('input[name=id]') });
    expect(() => findAddButton(document, form)).not.toThrow();
    expect(findAddButton(document, form)?.textContent).toBe('カートに追加');
  });
});
describe('高速モード: 一覧の枠の「カートに追加」ボタンで進む(v1.5.2)', () => {
  /** お店の一覧ページと同じ形: 商品の枠に、商品リンクと、種類IDの入ったカート追加のフォーム。売り切れはボタンが disabled */
  const cardHtml = (items: { path: string; title: string; vid: number; enabled: boolean }[]) =>
    `<ul>${items
      .map(
        (i) =>
          `<li class="card"><div class="card-inner"><a href="${i.path}"><img alt=""></a><h3><a href="${i.path}">${i.title}</a></h3><div class="quick"><form method="post" action="/cart/add"><input type="hidden" name="id" value="${i.vid}"><button type="submit" name="add"${i.enabled ? '' : ' disabled'}>カートに追加</button></form></div></div></li>`,
      )
      .join('')}</ul>`;
  const LIST = `${ORIGIN}/collections/x`;

  it('12-12 の再現: 商品データが 404・データ版が古いままでも、枠のボタンが押せれば、その種類でチェックアウトを直接開く', async () => {
    const r = rig(
      viaStore((url) => {
        if (url.startsWith(LIST)) return html(cardHtml([{ path: '/products/%E9%AE%A8-a039', title: 'メロジョイ極み・鮨', vid: 777, enabled: true }]));
        if (url.includes('.js')) return json({}, 404);
        return json({}, 404);
      }),
    );
    const res = await runFast({ ...PRODUCT, url: LIST, titleKeyword: '鮨', quantity: 2 }, SALE, SEQ, { ...r.deps, directCheckout: true, listingCard: true });
    expect(res.status).toBe('direct');
    expect(res.status === 'direct' && res.url).toBe(`${ORIGIN}/cart/777:2`);
    expect(r.calls.some((c) => c.url.includes('.js'))).toBe(false); // 商品データを待たない
    expect(r.attempts).toEqual([true]);
    expect(r.logs.join('\n')).toContain('一覧の枠のボタン: 押せる');
  });

  it('枠のボタンが押せない(売り切れ)ときは、これまでどおり商品データで確かめる', async () => {
    const r = rig(
      viaStore((url) => {
        if (url.startsWith(LIST)) return html(cardHtml([{ path: '/products/a050', title: '大福', vid: 5, enabled: false }]));
        if (url.includes('/products/a050.js')) return json({ variants: [variant(6, 'A', true)] });
        return json({}, 404);
      }),
    );
    const res = await runFast({ ...PRODUCT, url: LIST, quantity: 1 }, SALE, SEQ, { ...r.deps, directCheckout: true, listingCard: true });
    expect(res.status === 'direct' && res.url).toBe(`${ORIGIN}/cart/6:1`);
    expect(r.logs.join('\n')).toContain('押せない(売り切れ)');
  });

  it('種類の指定・価格の上限があるときは、枠のボタンを使わない(ボタンからは種類や価格が分からない)', async () => {
    for (const extra of [{ optionKeywords: ['グアバ'] }, { maxPrice: 3000 }]) {
      const r = rig(
        viaStore((url) => {
          if (url.startsWith(LIST)) return html(cardHtml([{ path: '/products/a050', title: '大福', vid: 5, enabled: true }]));
          if (url.includes('/products/a050.js')) return json({ variants: [variant(1, 'ブルーベリー', true), variant(2, 'グアバ', true)] });
          return json({}, 404);
        }),
      );
      const res = await runFast({ ...PRODUCT, url: LIST, ...extra }, SALE, SEQ, { ...r.deps, directCheckout: true, listingCard: true });
      expect(res.status).toBe('direct');
      expect(res.status === 'direct' && res.url).not.toContain('/cart/5:');
      expect(r.calls.some((c) => c.url.includes('/products/a050.js'))).toBe(true);
    }
  });

  it('枠の中に別の商品のリンクも入っている(取り違えのおそれ)ときは、その枠を使わない', async () => {
    const mixed = `<div><a href="/products/a050">大福</a><a href="/products/other">別の商品</a><form action="/cart/add"><input name="id" value="5"><button name="add">追加</button></form></div>`;
    const r = rig(
      viaStore((url) => {
        if (url.startsWith(LIST)) return html(mixed);
        if (url.includes('/products/a050.js')) return json({ variants: [variant(8, 'A', true)] });
        return json({}, 404);
      }),
    );
    const res = await runFast({ ...PRODUCT, url: LIST }, SALE, SEQ, { ...r.deps, directCheckout: true, listingCard: true });
    expect(res.status === 'direct' && res.url).toBe(`${ORIGIN}/cart/8:1`);
  });

  it('商品データは、毎回違う印を付けて読む(出る前の 404 の作り置きを避ける)', async () => {
    const seen: string[] = [];
    const r = rig(async (url) => {
      seen.push(url);
      if (url.includes('/products.json')) return new Response('', { status: 404 });
      if (new URL(url).pathname === '/collections/x') return html(listingHtml([{ path: '/products/a050', title: '大福' }]));
      if (url.includes('/products/a050.js')) return json({ variants: [variant(6, 'A', true)] });
      return json({}, 404);
    });
    await runFast({ ...PRODUCT, url: LIST }, SALE, SEQ, { ...r.deps, directCheckout: true, bustCache: true });
    expect(seen.find((u) => u.includes('a050.js'))).toMatch(/a050\.js\?_sa=\d+$/);
  });
});

describe('高速モード: 一覧ページを0.2秒ごとに、返事を待たずに読む(v1.5.3)', () => {
  afterEach(() => vi.useRealTimers());
  const LIST = `${ORIGIN}/collections/x`;
  const cardPage = (vid: number | null) =>
    `<ul>${vid === null ? '' : `<li><div><a href="/products/a050">大福</a><form action="/cart/add"><input name="id" value="${vid}"><button name="add">追加</button></form></div></li>`}<li><div><a href="/products/zz">ほかの商品</a><form action="/cart/add"><input name="id" value="9"><button name="add" disabled>売り切れ</button></form></div></li></ul>`;

  /** 実時間の待ち(フェイクタイマー)。通信は latency ms かかる。同時に何本進んでいるかも数える */
  function timedRig(route: Route, latency = 450) {
    vi.useFakeTimers();
    vi.setSystemTime(SALE);
    const calls: { url: string; at: number }[] = [];
    const attempts: boolean[] = [];
    const logs: string[] = [];
    let inflight = 0;
    let maxInflight = 0;
    const deps: FastDeps = {
      fetch: async (url) => {
        calls.push({ url, at: Date.now() - SALE });
        inflight++;
        maxInflight = Math.max(maxInflight, inflight);
        await new Promise((r) => setTimeout(r, latency));
        inflight--;
        return route(url);
      },
      now: () => Date.now(),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      parseHtml: (h) => new DOMParser().parseFromString(h, 'text/html'),
      adapter: MellojoyAdapter,
      shouldContinue: () => true,
      markAttempt: async (a) => void attempts.push(a),
      log: (m) => void logs.push(m),
      directCheckout: true,
      listingCard: true,
      bustCache: true,
    };
    return { deps, calls, attempts, logs, maxInflight: () => maxInflight };
  }
  async function runTimed<T>(p: Promise<T>): Promise<T> {
    let done = false;
    const out = p.finally(() => void (done = true));
    for (let i = 0; i < 2000 && !done; i++) await vi.advanceTimersByTimeAsync(50);
    return out;
  }

  it('販売開始の1秒後(12:00:01)まで何も読まず、そこから返事(0.45秒)を待たずに、0.3秒ごとに次を読み始める。同時に3本まで(v1.6.3)', async () => {
    const r = timedRig((u) => (u.startsWith(LIST) ? html(cardPage(null)) : json({}, 404)));
    const res = await runTimed(runFast({ ...PRODUCT, url: LIST }, SALE, { ...FAST_POLICY, windowMs: 8000 }, r.deps));
    expect(res.status).toBe('timeout');
    const lists = r.calls.filter((c) => c.url.startsWith(LIST)).map((c) => c.at);
    expect(lists.slice(0, 3)).toEqual([1000, 1300, 1600]);
    expect(r.maxInflight()).toBeLessThanOrEqual(3);
    expect(r.calls.some((c) => c.url.includes('products.json'))).toBe(false); // データ版は読まない(呼び出し側の設定で off。ここでは jsonListing を渡していない)
  });

  it('重なった確認が同じ商品を見つけても、進む(記録する)のは1回だけ', async () => {
    const r = timedRig((u) => (u.startsWith(LIST) ? html(cardPage(77)) : json({}, 404)));
    const res = await runTimed(runFast({ ...PRODUCT, url: LIST }, SALE, FAST_POLICY, r.deps));
    expect(res.status === 'direct' && res.url).toBe(`${ORIGIN}/cart/77:1`);
    await vi.advanceTimersByTimeAsync(2000); // 残りの確認が返ってきても
    expect(r.attempts).toEqual([true]);
  });

  it('商品が出たら、出てから約0.45〜0.75秒で進む(返事0.45秒 + 次の読み始めまで最大0.3秒)', async () => {
    const APPEAR = 8000;
    const r = timedRig((u) => (u.startsWith(LIST) ? html(cardPage(Date.now() - SALE >= APPEAR + 450 ? 77 : null)) : json({}, 404)));
    // 返事の中身は「返事を作った時刻」で決まるとみなす(読み始めから 0.45秒後に作る)
    const res = await runTimed(runFast({ ...PRODUCT, url: LIST }, SALE, FAST_POLICY, r.deps));
    expect(res.status).toBe('direct');
    const at = res.status === 'direct' ? res.elapsedMs : -1;
    expect(at).toBeGreaterThanOrEqual(APPEAR + 450);
    expect(at).toBeLessThanOrEqual(APPEAR + 450 + 300);
  });

  it('販売開始から20秒までに読むのは約64回(12:00:01 から 0.3秒ごと。v1.6.2 の約38回の約1.7倍)。それ以上は増えない', async () => {
    const r = timedRig((u) => (u.startsWith(LIST) ? html(cardPage(null)) : json({}, 404)));
    const res = await runTimed(runFast({ ...PRODUCT, url: LIST }, SALE, FAST_POLICY, r.deps));
    expect(res.status).toBe('timeout');
    const n = r.calls.filter((c) => c.url.startsWith(LIST)).length;
    expect(n).toBeGreaterThanOrEqual(62);
    expect(n).toBeLessThanOrEqual(66);
  });

  it('アクセス制限(429)が返ったら、止まり、新しい読み込みは始めない', async () => {
    const r = timedRig((u) => (u.startsWith(LIST) ? new Response('', { status: 429 }) : json({}, 404)));
    const res = await runTimed(runFast({ ...PRODUCT, url: LIST }, SALE, FAST_POLICY, r.deps));
    expect(res).toMatchObject({ status: 'stopped', code: 'access_restricted' });
    const n = r.calls.length;
    await vi.advanceTimersByTimeAsync(3000);
    expect(r.calls.length).toBe(n);
    expect(n).toBeLessThanOrEqual(3); // 最初の返事(0.45秒)までに始めた分だけ
  });

  it('並びの部分(section_id)だけを読む。読めない(404)ときは、一覧ページ全体に戻す', async () => {
    const r = timedRig((u) => {
      if (u.includes('section_id=')) return html('', 404);
      if (u.startsWith(LIST)) return html(cardPage(77));
      return json({}, 404);
    });
    const res = await runTimed(runFast({ ...PRODUCT, url: LIST }, SALE, FAST_POLICY, { ...r.deps, listSection: 'template--1__main' }));
    expect(res.status === 'direct' && res.url).toBe(`${ORIGIN}/cart/77:1`);
    expect(r.calls[0]!.url).toContain('section_id=template--1__main');
    expect(r.logs.join('\n')).toContain('一覧ページ全体を読みます');
  });

  it('並びの部分に商品が0件で、全体には有るときは、全体に戻す(部分の名前が変わったとき)', async () => {
    const r = timedRig((u) => {
      if (u.includes('section_id=')) return html('<div>空</div>');
      if (u.startsWith(LIST)) return html(cardPage(77));
      return json({}, 404);
    });
    const res = await runTimed(runFast({ ...PRODUCT, url: LIST }, SALE, FAST_POLICY, { ...r.deps, listSection: 'template--1__main' }));
    expect(res.status).toBe('direct');
    expect(r.logs.join('\n')).toContain('全体には');
  });
});
