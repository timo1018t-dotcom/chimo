// @vitest-environment jsdom
// 行ごとの本命・予備。模擬通信だけで確かめる(本物のお店には接続しない)。
import { describe, expect, it } from 'vitest';
import { ChiikawaAdapter, FAST_POLICY as CK_FAST } from '../../src/adapters/chiikawa';
import { runFastItems } from '../../src/content/fastitems';
import type { FastDeps } from '../../src/content/fastpath';
import { applyItems, backupPairs, draftToItem, itemToDraft, productItems } from '../../src/core/itemdraft';
import { validateItems } from '../../src/core/validation';
import type { Product, ProductItem } from '../../src/types';

const CK = 'https://chiikawamarket.jp';
const SALE = new Date('2026-12-18T02:00:00Z').getTime();
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
const v = (id: number, available: boolean, price = 1000) => ({ id, title: 'Default Title', public_title: null, option1: 'Default Title', available, price });
const pj = (title: string, variants: unknown[]) => ({ title, tags: [], variants });

function rig(route: (url: string) => Response) {
  let clock = SALE;
  const calls: string[] = [];
  const deps: FastDeps = {
    fetch: async (url) => {
      const u = url.replace(/[?&]_sa=\d+/, '');
      calls.push(u.replace(CK, ''));
      clock += 70;
      return route(u);
    },
    now: () => clock,
    sleep: async (ms) => void (clock += ms),
    parseHtml: (h) => new DOMParser().parseFromString(h, 'text/html'),
    adapter: ChiikawaAdapter,
    shouldContinue: () => true,
    markAttempt: async () => undefined,
    directCheckout: true,
    bustCache: true,
    listingCard: true,
  };
  return { deps, calls };
}

const it1 = (n: number, extra: Partial<ProductItem> = {}): ProductItem => ({ keyword: '', detail: [], quantity: 1, url: `${CK}/products/${n}`, ...extra });
const prod = (items: ProductItem[], extra: Partial<Product> = {}): Product => ({ id: 'p', name: 't', url: items[0]!.url!, quantity: 1, maxPrice: null, enabled: true, items, ...extra });
const data = (state: Record<string, 'in' | 'out' | 'err'>) => (url: string): Response => {
  const m = /\/products\/(\d+)\.js$/.exec(url);
  const k = m?.[1] ?? '';
  const s = state[k];
  if (s === 'err') return new Response('', { status: 500 });
  if (!s) throw new Error(`想定外の通信: ${url}`);
  return json(pj(`商品${k}`, [v(Number(k) * 10, s === 'in')]));
};

describe('行ごとの本命・予備: 動き', () => {
  const items = [it1(1), it1(2), it1(3, { backup: true })]; // 3 は 2 の予備

  it('本命が明確に売り切れのときだけ、予備に替える。予備の分は、本命が売り切れと分かったあとで初めて読む', async () => {
    const r = rig(data({ '1': 'in', '2': 'out', '3': 'in' }));
    const res = await runFastItems(prod(items), SALE, CK_FAST, r.deps);
    expect(res).toMatchObject({ status: 'direct', url: `${CK}/cart/10:1,30:1` });
    // 最初の確認では、予備(3)は読まない
    expect(r.calls.slice(0, 2)).toEqual(['/products/1.js', '/products/2.js']);
    expect(r.calls).toContain('/products/3.js');
  });

  it('本命が買えるなら、予備は読まず、買わない', async () => {
    const r = rig(data({ '1': 'in', '2': 'in' }));
    const res = await runFastItems(prod(items), SALE, CK_FAST, r.deps);
    expect(res).toMatchObject({ status: 'direct', url: `${CK}/cart/10:1,20:1` });
    expect(r.calls.some((c) => c.includes('/products/3'))).toBe(false);
  });

  it('本命の在庫を読めない(エラー・不明)ときは、予備に替えない。予備は読みもしない', async () => {
    const r = rig(data({ '1': 'in', '2': 'err', '3': 'in' }));
    const res = await runFastItems(prod(items), SALE, CK_FAST, r.deps);
    // 1 だけでは「全部そろった」ではないが、link モードは買える分で進む。予備(3)は入らない
    expect(res).toMatchObject({ status: 'direct', url: `${CK}/cart/10:1` });
    expect(r.calls.some((c) => c.includes('/products/3'))).toBe(false);
  });

  it('本命が価格の上限を超えているだけ(売り切れではない)なら、予備に替えない', async () => {
    const r = rig((url) => (url.endsWith('/products/2.js') ? json(pj('商品2', [v(20, true, 900000)])) : data({ '1': 'in', '3': 'in' })(url)));
    const res = await runFastItems(prod(items, { maxPrice: 5000 }), SALE, CK_FAST, r.deps);
    expect(res).toMatchObject({ status: 'direct', url: `${CK}/cart/10:1` });
    expect(r.calls.some((c) => c.includes('/products/3'))).toBe(false);
  });

  it('予備にも価格の上限・数量の制限は同じようにかかる', async () => {
    const r = rig((url) => (url.endsWith('/products/3.js') ? json(pj('商品3', [v(30, true, 900000)])) : data({ '1': 'in', '2': 'out' })(url)));
    const res = await runFastItems(prod(items, { maxPrice: 5000 }), SALE, CK_FAST, r.deps);
    expect(res).toMatchObject({ status: 'direct', url: `${CK}/cart/10:1` });
  });

  it('cart(1個だけ先に開く)で予備を選んだら、本命も入れ終わった行として残りに数えない', async () => {
    const two = [it1(1, { quantity: 2 }), it1(2, { backup: true })];
    const r = rig(data({ '1': 'out', '2': 'in' }));
    const res = await runFastItems(prod(two), SALE, CK_FAST, r.deps, '高速', { mode: 'cart' });
    expect(res).toMatchObject({ status: 'direct', url: `${CK}/cart/20:1` });
    expect((res as { rows?: number[] }).rows?.slice().sort()).toEqual([1, 2]);
  });

  it('本命(2つ目)を先に開いたら、その予備(3つ目)は残りに数えない。1つ目も予備なしの本命として残る', async () => {
    const r = rig(data({ '1': 'out', '2': 'in', '3': 'in' }));
    const res = await runFastItems(prod(items), SALE, CK_FAST, r.deps, '高速', { mode: 'cart' });
    expect(res).toMatchObject({ status: 'direct', url: `${CK}/cart/20:1` });
    expect((res as { rows?: number[] }).rows?.slice().sort()).toEqual([2, 3]);
  });

  it('旧設定(backup なし)は、これまでどおり、すべて本命', async () => {
    const r = rig(data({ '1': 'in', '2': 'out', '3': 'in' }));
    const res = await runFastItems(prod([it1(1), it1(2), it1(3)]), SALE, CK_FAST, r.deps);
    expect(res).toMatchObject({ status: 'direct', url: `${CK}/cart/10:1,30:1` });
  });
});

describe('行ごとの本命・予備: 設定', () => {
  const ok = [it1(1), it1(2), it1(3, { backup: true })];
  it('1つ目は予備にできない。予備のすぐ下に予備は置けない', () => {
    expect(validateItems(ok, `${CK}/products/1`)).toBeNull();
    expect(validateItems([it1(1, { backup: true }), it1(2)], `${CK}/products/1`)).toContain('1つ目は本命');
    expect(validateItems([...ok, it1(4, { backup: true })], `${CK}/products/1`)).toContain('予備は、本命1つに1つまで');
  });
  it('組は「予備のすぐ上が本命」のときだけ。画面の行 ⇄ 保存の往復で予備の印が残る', () => {
    expect(backupPairs(ok)).toEqual([{ primary: 2, backup: 3 }]);
    expect(draftToItem(itemToDraft(ok[2]!)).backup).toBe(true);
    expect(draftToItem(itemToDraft(ok[1]!)).backup).toBeUndefined();
  });
  it('単品に戻すと予備は消え、先頭は本命のまま。数量・価格上限・自動購入などは変わらない', () => {
    const p: Product = { ...prod(ok), maxPrice: 3000, quantity: 2 };
    const back = applyItems(p, productItems(p).slice(0, 1));
    expect(back.items).toBeUndefined();
    expect(back.maxPrice).toBe(3000);
    const forced = applyItems(p, [{ ...ok[0]!, backup: true }, ok[1]!]);
    expect(forced.items?.[0]?.backup).toBeUndefined();
  });
});

describe('通常の取得で読んだ商品データの通知(カタログの価格の反映用。新しい通信はしない)', () => {
  it('読んだ商品データを observe に渡す。通知が例外を出しても、購入の流れは止まらない。通信の回数は変わらない', async () => {
    const seen: { title: string; variants: { id: number; price: number | null }[] }[] = [];
    const a = rig(data({ '1': 'in', '2': 'in' }));
    const baseline = await runFastItems(prod([it1(1), it1(2)]), SALE, CK_FAST, a.deps);
    const b = rig(data({ '1': 'in', '2': 'in' }));
    b.deps.observe = (o) => void seen.push(o);
    const res = await runFastItems(prod([it1(1), it1(2)]), SALE, CK_FAST, b.deps);
    expect(res.status).toBe(baseline.status);
    expect(b.calls).toEqual(a.calls);
    expect(baseline.status).toBe('direct');
    expect(seen[0]).toMatchObject({ title: '商品1', variants: [{ id: 10 }] });
    const c = rig(data({ '1': 'in', '2': 'in' }));
    c.deps.observe = () => {
      throw new Error('反映に失敗');
    };
    expect((await runFastItems(prod([it1(1), it1(2)]), SALE, CK_FAST, c.deps)).status).toBe(baseline.status);
  });
});
