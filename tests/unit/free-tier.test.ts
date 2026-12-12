// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { FAST_POLICY, MellojoyAdapter, resetMellojoyState } from '../../src/adapters/mellojoy';
import { runFast, type FastDeps } from '../../src/content/fastpath';
import { FREE_TOP_URL, freeProduct, type Tier } from '../../src/core/tier';
import type { Product } from '../../src/types';
import { LIVE_PRODUCT, makeService } from './helpers';

const ORIGIN = 'https://www.mellojoyjapan.com';
const SALE = new Date('2026-12-05T03:00:00Z').getTime();
beforeEach(() => resetMellojoyState());

describe('無料版: 実行する設定(画面だけでなく内部でも制限する)', () => {
  const PAID: Product = { ...LIVE_PRODUCT, url: `${ORIGIN}/collections/x`, titleKeyword: '鮨', optionKeywords: ['いくら'], quantity: 3, maxPrice: 4000, items: [{ keyword: '鮨', detail: [], quantity: 3 }, { keyword: '大福', detail: [], quantity: 2 }] };

  it('無料版の設定: URLはトップページ固定・商品名/種類/複数のアイテムは無し・個数1・価格の上限はそのまま', () => {
    const f = freeProduct(PAID);
    expect(f).toMatchObject({ url: FREE_TOP_URL, quantity: 1, maxPrice: 4000, freePick: true, enabled: true });
    expect(f.titleKeyword).toBeUndefined();
    expect(f.optionKeywords).toBeUndefined();
    expect(f.items).toBeUndefined();
    expect(freeProduct(null)).toMatchObject({ url: FREE_TOP_URL, quantity: 1, maxPrice: null });
  });

  it('無料版のあいだは、実行に使う商品が無料版の設定になる。保存してある設定は書き換えない。有料版に戻ると元の設定で動く', async () => {
    let tier: Tier = 'free';
    const { store, service, env } = makeService();
    (env as unknown as { tier: () => Tier }).tier = () => tier;
    await store.setProduct(PAID);
    const st = await service.handle({ t: 'state' });
    expect(st.ok && st.data && (st.data as { activeProduct: Product }).activeProduct).toMatchObject({ url: FREE_TOP_URL, quantity: 1, freePick: true });
    expect(await store.getProduct()).toEqual(PAID);
    tier = 'paid';
    const st2 = await service.handle({ t: 'state' });
    expect(st2.ok && (st2.data as { activeProduct: Product }).activeProduct).toEqual(PAID);
  });

  it('無料版は、商品を登録していなくても「開始」できる(トップページの新着を選ぶ)', async () => {
    const { service, env } = makeService();
    (env as unknown as { tier: () => Tier }).tier = () => 'free';
    const r = await service.handle({ t: 'start', mode: 'live' });
    expect(r.ok).toBe(true);
    const ctx = await service.handle({ t: 'ctx' });
    expect(ctx.ok && (ctx.data as { product: Product }).product).toMatchObject({ url: FREE_TOP_URL, freePick: true, quantity: 1 });
  });
});

describe('無料版の商品の選び方: 販売開始のあとに、トップページに新しく出た商品(設計案。模擬のお店で確認)', () => {
  const page = (items: { h: string; vid: number; on: boolean }[]) =>
    `<ul>${items.map((i) => `<li><div><a href="/products/${i.h}">商品 ${i.h}</a><form action="/cart/add"><input name="id" value="${i.vid}"><button name="add"${i.on ? '' : ' disabled'}>追加</button></form></div></li>`).join('')}</ul>`;
  function rig(pages: string[]) {
    let clock = SALE;
    let n = 0;
    const attempts: boolean[] = [];
    const logs: string[] = [];
    const deps: FastDeps = {
      fetch: async (url) => {
        clock += 60;
        if (new URL(url).pathname === '/') return new Response(pages[Math.min(n++, pages.length - 1)]!, { status: 200, headers: { 'Content-Type': 'text/html' } });
        return new Response('{}', { status: 404 });
      },
      now: () => clock,
      sleep: async (ms) => void (clock += ms),
      parseHtml: (h) => new DOMParser().parseFromString(h, 'text/html'),
      adapter: MellojoyAdapter,
      shouldContinue: () => true,
      markAttempt: async (a) => void attempts.push(a),
      log: (m) => void logs.push(m),
      directCheckout: true,
      listingCard: true,
    };
    return { deps, attempts, logs };
  }
  const SEQ = { ...FAST_POLICY, intervalMs: 300, maxInFlight: 1 };
  const before = [{ h: 'old-a', vid: 1, on: false }, { h: 'old-b', vid: 2, on: true }];

  it('最初に読んだ一覧を「前からある商品」として覚え、新しく出た商品(在庫あり)を1個、チェックアウトで開く。前からある在庫ありの商品は選ばない', async () => {
    const r = rig([page(before), page(before), page([{ h: 'new-sushi', vid: 77, on: true }, ...before])]);
    const res = await runFast(freeProduct(null), SALE, SEQ, r.deps);
    expect(res.status === 'direct' && res.url).toBe(`${ORIGIN}/cart/77:1`);
    expect(r.attempts).toEqual([true]);
    expect(r.logs.join('\n')).toContain('前からある商品2件を覚えました');
  });

  it('販売開始の前に覚えた商品を渡せば、最初の読み込みから新着を選べる(遅れて開いたときに、新着を「前からある」と取り違えない)', async () => {
    const r = rig([page([{ h: 'new-sushi', vid: 77, on: true }, ...before])]);
    const res = await runFast(freeProduct(null), SALE, SEQ, { ...r.deps, baseline: ['old-a', 'old-b'] });
    expect(res.status === 'direct' && res.url).toBe(`${ORIGIN}/cart/77:1`);
  });

  it('新しく出た商品が売り切れ(ボタンが押せない)なら進まない', async () => {
    const r = rig([page([{ h: 'new-sushi', vid: 77, on: false }, ...before])]);
    const res = await runFast(freeProduct(null), SALE, { ...SEQ, windowMs: 1500 }, { ...r.deps, baseline: ['old-a', 'old-b'] });
    expect(res.status).toBe('timeout');
    expect(r.attempts).toEqual([]);
  });

  it('個数は、保存してある設定が3個でも1個', async () => {
    const r = rig([page([{ h: 'new-sushi', vid: 77, on: true }, ...before])]);
    const res = await runFast(freeProduct({ ...LIVE_PRODUCT, quantity: 3, maxPrice: null }), SALE, SEQ, { ...r.deps, baseline: ['old-a', 'old-b'] });
    expect(res.status === 'direct' && res.url).toBe(`${ORIGIN}/cart/77:1`);
  });
});
