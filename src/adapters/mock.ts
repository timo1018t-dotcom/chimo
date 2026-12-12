import type { PageKind, PageSnapshot, StockReading } from '../types';
import type { SiteAdapter } from './types';

/**
 * 拡張機能に同梱の模擬ECサイト(mock-store/)用アダプター。
 * 実在のショップには一切アクセスしない。自動カート・自動チェックアウトを含む全機能を検証できる。
 *
 * 「商品ページ構造の変化」を再現するため、模擬サイトは構造変更モードで
 * data-sa-* 属性とID を別名にする。その場合 parse() は stock: 'unknown' を返す。
 */
export const MOCK_PATH_PREFIX = '/mock-store/';
/** アプリ内デモの仮想ホスト名。".invalid" は予約済みで実在せず、名前解決もされない。 */
export const DEMO_HOST = 'demo.stock-assist.invalid';

const PAGE_KINDS = ['product', 'cart', 'checkout', 'queue', 'payment', 'login', 'blocked', 'error'] as const;

const text = (el: Element | null) => (el?.textContent ?? '').trim();
const num = (v: string | null | undefined): number | undefined => {
  if (v === null || v === undefined || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};

export const MockStoreAdapter: SiteAdapter = {
  id: 'mock-store',
  label: '模擬ECサイト(デモ)',
  capabilities: { autoMonitor: true, autoCart: true, autoCheckout: true },

  matches(url) {
    if (url.protocol === 'https:' && url.hostname === DEMO_HOST) return url.pathname.startsWith(MOCK_PATH_PREFIX);
    return url.protocol === 'chrome-extension:' && url.pathname.startsWith(MOCK_PATH_PREFIX);
  },

  productKey(url) {
    return url.searchParams.get('id');
  },

  parse(doc, url): PageSnapshot {
    const page = doc.body?.getAttribute('data-page') ?? '';
    const kind: PageKind = (PAGE_KINDS as readonly string[]).includes(page) ? (page as PageKind) : 'unknown';
    const snap: PageSnapshot = { kind };

    if (kind === 'product') {
      const root = doc.querySelector('[data-sa-product]');
      const key = this.productKey(url);
      if (key) snap.productKey = key;
      if (!root) {
        snap.stock = 'unknown'; // 構造が変わって読めない
        return snap;
      }
      snap.productKey = root.getAttribute('data-sa-product') ?? snap.productKey;
      snap.title = text(root.querySelector('[data-sa-title]'));
      const stock = root.getAttribute('data-sa-stock') as StockReading | null;
      snap.stock = stock === 'in' || stock === 'out' || stock === 'ended' ? stock : 'unknown';
      const price = num(root.getAttribute('data-sa-price'));
      if (price !== undefined) snap.price = price;
      const lim = num(root.getAttribute('data-sa-max-per-order'));
      if (lim !== undefined) snap.maxPerOrder = lim;
      const cart = num(doc.querySelector('[data-sa-cart-count]')?.getAttribute('data-sa-cart-count'));
      if (cart !== undefined) snap.cartQuantity = cart;
      const t0 = num(doc.body.getAttribute('data-sa-restocked-at'));
      if (t0 !== undefined) snap.restockedAt = t0;
    } else if (kind === 'cart') {
      snap.cartQuantity = num(doc.querySelector('[data-sa-cart-qty]')?.getAttribute('data-sa-cart-qty')) ?? 0;
      snap.cartHasOther = doc.querySelector('[data-sa-cart-other="1"]') !== null;
      const total = num(doc.querySelector('[data-sa-total]')?.getAttribute('data-sa-total'));
      if (total !== undefined) snap.total = total;
    } else if (kind === 'checkout') {
      const total = num(doc.querySelector('[data-sa-total]')?.getAttribute('data-sa-total'));
      if (total !== undefined) snap.total = total;
    }
    return snap;
  },

  addToCart(doc, quantity) {
    const btn = doc.querySelector<HTMLButtonElement>('[data-sa-add-to-cart]');
    if (!btn || btn.disabled) return false;
    const qty = doc.querySelector<HTMLInputElement>('[data-sa-qty]');
    if (qty) qty.value = String(quantity);
    btn.click();
    return true;
  },

  cartUrl(url) {
    return new URL('cart.html', url).toString();
  },

  checkoutUrl(url) {
    return new URL('checkout.html', url).toString();
  },
};
