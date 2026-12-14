// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { FAST_POLICY, MellojoyAdapter, resetMellojoyState } from '../../src/adapters/mellojoy';
import { runFast, type FastDeps } from '../../src/content/fastpath';
import { FREE_ITEMS, FREE_TOP_URL, freeProduct, type Tier } from '../../src/core/tier';
import type { Product } from '../../src/types';
import { LIVE_PRODUCT, makeService } from './helpers';

const ORIGIN = 'https://www.mellojoyjapan.com';
// ちょうどの分から30秒ずらす(Controller は確認を遅らせない。遅らせる動きは fastpath.test で確かめる)
const SALE = new Date('2026-12-05T03:00:30Z').getTime();
beforeEach(() => resetMellojoyState());

describe('無料版: 実行する設定(画面だけでなく内部でも制限する)', () => {
  const PAID: Product = { ...LIVE_PRODUCT, url: `${ORIGIN}/collections/x`, titleKeyword: '鮨', optionKeywords: ['いくら'], quantity: 3, maxPrice: 4000, items: [{ keyword: '鮨', detail: [], quantity: 3 }, { keyword: '大福', detail: [], quantity: 2 }] };

  it('無料版の設定: URLはトップページ固定・商品名は決まった一覧(利用者の商品名は使わない)・種類/複数のアイテムは無し・個数1・価格の上限はそのまま', () => {
    const f = freeProduct(PAID);
    expect(f).toMatchObject({ url: FREE_TOP_URL, quantity: 1, maxPrice: 4000, enabled: true, titleKeyword: FREE_ITEMS.join('\n') });
    expect(f.titleKeyword).not.toContain('鮨');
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
    expect(st.ok && st.data && (st.data as { activeProduct: Product }).activeProduct).toMatchObject({ url: FREE_TOP_URL, quantity: 1, titleKeyword: FREE_ITEMS.join('\n') });
    expect(await store.getProduct()).toEqual(PAID);
    tier = 'paid';
    const st2 = await service.handle({ t: 'state' });
    expect(st2.ok && (st2.data as { activeProduct: Product }).activeProduct).toEqual(PAID);
  });

  it('無料版は、商品を登録していなくても「開始」できる(決まった一覧の商品を探す)', async () => {
    const { service, env } = makeService();
    (env as unknown as { tier: () => Tier }).tier = () => 'free';
    const r = await service.handle({ t: 'start', mode: 'live' });
    expect(r.ok).toBe(true);
    const ctx = await service.handle({ t: 'ctx' });
    expect(ctx.ok && (ctx.data as { product: Product }).product).toMatchObject({ url: FREE_TOP_URL, quantity: 1, titleKeyword: FREE_ITEMS.join('\n') });
  });
});

describe('無料版の商品の選び方: 決まった一覧の商品だけを、トップページから探す(模擬のお店で確認)', () => {
  const page = (items: { h: string; name: string; vid: number; on: boolean }[]) =>
    `<ul>${items.map((i) => `<li><div><a href="/products/${i.h}">${i.name}</a><form action="/cart/add"><input name="id" value="${i.vid}"><button name="add"${i.on ? '' : ' disabled'}>追加</button></form></div></li>`).join('')}</ul>`;
  function rig(html: string) {
    let clock = SALE;
    const attempts: boolean[] = [];
    const deps: FastDeps = {
      fetch: async (url) => {
        clock += 60;
        if (new URL(url).pathname === '/') return new Response(html, { status: 200, headers: { 'Content-Type': 'text/html' } });
        return new Response('{}', { status: 404 });
      },
      now: () => clock,
      sleep: async (ms) => void (clock += ms),
      parseHtml: (h) => new DOMParser().parseFromString(h, 'text/html'),
      adapter: MellojoyAdapter,
      shouldContinue: () => true,
      markAttempt: async (a) => void attempts.push(a),
      directCheckout: true,
      listingCard: true,
    };
    return { deps, attempts };
  }
  const SEQ = { ...FAST_POLICY, intervalMs: 300, maxInFlight: 1, windowMs: 1500, startDelayMs: 0 };

  it('一覧にある商品(モメンドウフ)が買えれば、1個のチェックアウトを開く。一覧に無い商品(鮨)は、買えても選ばない', async () => {
    const r = rig(page([{ h: 'sushi', name: 'メロジョイ極み・鮨', vid: 1, on: true }, { h: 'tofu', name: 'ムースクリーム- メロジョイモメンドウフ', vid: 77, on: true }]));
    const res = await runFast(freeProduct(null), SALE, SEQ, r.deps);
    expect(res.status === 'direct' && res.url).toBe(`${ORIGIN}/cart/77:1`);
    expect(r.attempts).toEqual([true]);
  });

  it('一覧にある商品が売り切れ(ボタンが押せない)なら進まない', async () => {
    const r = rig(page([{ h: 'tofu', name: 'メロジョイモメンドウフ', vid: 77, on: false }]));
    const res = await runFast(freeProduct(null), SALE, SEQ, r.deps);
    expect(res.status).toBe('timeout');
    expect(r.attempts).toEqual([]);
  });

  it('個数は、保存してある設定が3個でも1個。保存してある商品名(鮨)は使わない', async () => {
    const r = rig(page([{ h: 'sushi', name: 'メロジョイ極み・鮨', vid: 1, on: true }, { h: 'orange', name: 'スイートオレンジ', vid: 9, on: true }]));
    const res = await runFast(freeProduct({ ...LIVE_PRODUCT, quantity: 3, maxPrice: null, titleKeyword: '鮨' }), SALE, SEQ, r.deps);
    expect(res.status === 'direct' && res.url).toBe(`${ORIGIN}/cart/9:1`);
  });
});
