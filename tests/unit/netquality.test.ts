import { describe, expect, it } from 'vitest';
import { addSample, emptyNet, MAX_SAMPLES, measured, netKind, summarize, validNet } from '../../src/core/netquality';

describe('通信品質', () => {
  it('URLのパスで種別を分ける', () => {
    expect(netKind('https://s.example/cart/add.js')).toBe('add');
    expect(netKind('https://s.example/cart.js?x=1')).toBe('cart');
    expect(netKind('https://s.example/products/abc.js?_sa=1')).toBe('product');
    expect(netKind('https://s.example/collections/all')).toBe('list');
    expect(netKind('https://s.example/products.json')).toBe('other');
  });
  it('生のサンプルから集計する。エラー・タイムアウトは数え、所要msの統計には入れない', () => {
    let s = emptyNet();
    for (const [ms, r] of [[100, 0], [300, 0], [200, 1], [9000, 3], [50, 2]] as const) s = addSample(s, 'list', ms, r);
    const m = summarize(s.list);
    expect(m).toMatchObject({ count: 5, httpErrors: 1, errors: 1, timeouts: 1 });
    expect(m.answered.median).toBe(200);
    expect(m.answered.max).toBe(300);
  });
  it('件数に上限がある。壊れた保存値は捨てる', () => {
    let s = emptyNet();
    for (let i = 0; i < MAX_SAMPLES + 20; i++) s = addSample(s, 'cart', i, 0);
    expect(s.cart).toHaveLength(MAX_SAMPLES);
    expect(validNet({ cart: [[1, 0], ['x', 0], [2, 9], null], list: 'bad' })).toMatchObject({ cart: [[1, 0]], list: [] });
  });
  it('保存するのは [ms, 結果] だけ(URLを含まない)', () => {
    let s = emptyNet();
    s = addSample(s, 'product', 120, 0);
    expect(JSON.stringify(s)).toBe('{"list":[],"product":[[120,0]],"cart":[],"add":[],"other":[]}');
  });
  it('fetch を包んでも、返事とエラーはそのまま。記録の失敗は影響しない', async () => {
    const rec: unknown[] = [];
    let t = 0;
    const now = () => (t += 10);
    const ok = measured(async () => ({ status: 200 }) as Response, (k, ms, r) => rec.push([k, ms, r]), now);
    expect((await ok('https://s.example/cart.js')).status).toBe(200);
    const ac = new AbortController();
    ac.abort();
    const to = measured(async () => { throw Object.assign(new Error('x'), { name: 'AbortError' }); }, (k, ms, r) => rec.push([k, ms, r]), now);
    await expect(to('https://s.example/a', { signal: ac.signal })).rejects.toThrow('x');
    const bad = measured(async () => ({ status: 429 }) as Response, () => { throw new Error('boom'); }, now);
    expect((await bad('https://s.example/a')).status).toBe(429);
    expect(rec).toEqual([['cart', 10, 0], ['list', 10, 3]]);
  });
});
