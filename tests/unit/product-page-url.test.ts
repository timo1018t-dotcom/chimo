import { describe, expect, it } from 'vitest';
import { validateProduct } from '../../src/core/validation';
import { LIVE_PRODUCT, makeService } from './helpers';

describe('登録できるURL(対応しているお店は、商品ページだけ)', () => {
  const base = { id: 'p1', name: '商品', quantity: 1, maxPrice: null };
  it('トップページ・一覧ページは、エラーにする', () => {
    for (const url of ['https://www.mellojoyjapan.com/', 'https://www.mellojoyjapan.com/collections/all', 'https://www.mellojoyjapan.com/cart']) {
      const r = validateProduct({ ...base, url }, []);
      expect(r.ok).toBe(false);
      expect(r.errors['url']).toContain('商品ページ');
    }
  });
  it('商品ページは通る。対応していないお店は、そのまま通る(通知とカウントダウンだけ使える)', () => {
    expect(validateProduct({ ...base, url: 'https://www.mellojoyjapan.com/products/abc?variant=1' }, []).ok).toBe(true);
    expect(validateProduct({ ...base, url: 'https://example.com/' }, []).ok).toBe(true);
  });
  it('すでに保存されているURLがトップページのとき、開始で理由を返して、動き出さない', async () => {
    const { store, service } = makeService();
    await store.setProduct({ ...LIVE_PRODUCT, url: 'https://www.mellojoyjapan.com/' });
    const r = await service.handle({ t: 'start', mode: 'live' });
    expect(r.ok).toBe(false);
    expect((r as { message?: string }).message).toContain('商品のページではありません');
    expect((await store.getRun()).running).toBe(false);
  });
});
