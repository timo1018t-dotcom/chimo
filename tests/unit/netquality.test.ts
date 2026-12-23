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

import { applyPending, createNetSink, MAX_PENDING, PENDING_PREFIX, type NetLocal } from '../../src/core/netquality';
import { vi } from 'vitest';

function fakeLocal(): NetLocal & { m: Map<string, string> } {
  const m = new Map<string, string>();
  return {
    m,
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
    key: (i) => [...m.keys()][i] ?? null,
    get length() {
      return m.size;
    },
  };
}
function fakeKv() {
  const m = new Map<string, unknown>();
  const kv = {
    m,
    fail: false,
    async get<T>(k: string, f: T): Promise<T> {
      return m.has(k) ? (JSON.parse(m.get(k) as string) as T) : f;
    },
    async set(k: string, v: unknown): Promise<void> {
      if (kv.fail) throw new Error('save failed');
      m.set(k, JSON.stringify(v));
    },
  };
  return kv;
}
const total = (s: { list: unknown[] }) => s.list.length;

describe('通信品質の保存(未保存分の退避・併合)', () => {
  it('5秒未満で画面遷移しても、同期で退避してあり、次のページで回収される(二重に数えない)', async () => {
    vi.useFakeTimers();
    const kv = fakeKv();
    const local = fakeLocal();
    const a = createNetSink({ kv, local, pageId: 'pA' });
    await a.load();
    a.record('list', 100, 0);
    a.record('list', 200, 0);
    // 保存はまだ(5秒前)。でも退避は同期で済んでいる。ここで画面遷移(保存は間に合わない)
    expect(kv.m.has('net-quality')).toBe(false);
    expect(local.m.has(PENDING_PREFIX + 'pA')).toBe(true);
    const b = createNetSink({ kv, local, pageId: 'pB' });
    await b.load();
    expect(total(b.view())).toBe(2);
    expect(local.m.has(PENDING_PREFIX + 'pA')).toBe(false);
    // 元のページが遅れて保存を終えても、二重にならない
    await a.flush();
    const c = createNetSink({ kv, local, pageId: 'pC' });
    await c.load();
    expect(total(c.view())).toBe(2);
    vi.useRealTimers();
  });
  it('重複したイベント(pagehide と 非表示が続けて来る)でも1回だけ入る。保存後は退避が消える', async () => {
    const kv = fakeKv();
    const local = fakeLocal();
    const s = createNetSink({ kv, local, pageId: 'p1' });
    await s.load();
    s.record('cart', 50, 0);
    await Promise.all([s.flush(), s.flush(), s.flush()]);
    const stored = JSON.parse(kv.m.get('net-quality') as string);
    expect(stored.cart).toHaveLength(1);
    expect(local.m.size).toBe(0);
    s.record('cart', 60, 0);
    await s.flush();
    expect(JSON.parse(kv.m.get('net-quality') as string).cart).toEqual([[50, 0], [60, 0]]);
  });
  it('保存に失敗しても退避は残り、あとの保存・回収で入る。画面の値は保存前後で変わらない', async () => {
    vi.useFakeTimers();
    const kv = fakeKv();
    const local = fakeLocal();
    const s = createNetSink({ kv, local, pageId: 'p1', retryMs: 1000 });
    await s.load();
    kv.fail = true;
    s.record('add', 10, 0);
    await s.flush();
    expect(local.m.has(PENDING_PREFIX + 'p1')).toBe(true);
    expect(s.view().add).toHaveLength(1);
    kv.fail = false;
    await vi.advanceTimersByTimeAsync(1500);
    expect(JSON.parse(kv.m.get('net-quality') as string).add).toEqual([[10, 0]]);
    expect(local.m.size).toBe(0);
    expect(s.view().add).toHaveLength(1);
    vi.useRealTimers();
  });
  it('他のタブの保存を、古い全件で上書きしない(差分だけ併合)', async () => {
    const kv = fakeKv();
    const a = createNetSink({ kv, local: fakeLocal(), pageId: 'pA' });
    const b = createNetSink({ kv, local: fakeLocal(), pageId: 'pB' });
    await a.load();
    await b.load(); // 両方とも、空の状態を読んだ
    a.record('list', 1, 0);
    await a.flush();
    b.record('list', 2, 0);
    await b.flush(); // b の読み込み時点は空。それでも a の分は消えない
    const stored = JSON.parse(kv.m.get('net-quality') as string);
    expect(stored.list).toEqual([[1, 0], [2, 0]]);
  });
  it('件数の上限を保つ。URL等は含まない', async () => {
    const kv = fakeKv();
    const local = fakeLocal();
    const s = createNetSink({ kv, local, pageId: 'p1' });
    await s.load();
    for (let i = 0; i < MAX_PENDING + 50; i++) s.record('list', i, 0);
    expect(JSON.parse(local.m.get(PENDING_PREFIX + 'p1') as string).s).toHaveLength(MAX_PENDING);
    await s.flush();
    expect(JSON.parse(kv.m.get('net-quality') as string).list).toHaveLength(MAX_SAMPLES);
    expect(JSON.stringify([...local.m.values(), ...kv.m.values()])).not.toMatch(/https?:/);
  });
  it('applyPending: 保存済みの連番より後だけ足す', () => {
    const first = applyPending({}, 'p', [[0, 'list', 1, 0], [1, 'list', 2, 0]]);
    const again = applyPending(first, 'p', [[0, 'list', 1, 0], [1, 'list', 2, 0], [2, 'list', 3, 0]]);
    expect(again.list).toEqual([[1, 0], [2, 0], [3, 0]]);
  });
});
