import type { Capabilities, PageKind, PageSnapshot, StockReading } from '../types';
import type { SiteAdapter } from './types';

/**
 * MellojoyJapan (Shopify) 用アダプター。
 *
 * 【規約上の扱い】docs/research.md 参照。利用規約 Section 12 はクロール/スクレイピングを禁止し、
 * 自動化ツールを許可する記載はない。運営者の書面許諾が確認できるまで、
 * 自動監視・自動カート・自動チェックアウトは **すべて無効**(下の定数)。
 *
 * 有効なのは「ユーザーが自分で開いたページ」の表示内容を読み取り、通知で知らせる補助のみ。
 * このアダプターはページを自動で再読み込みしたり、サイトへ追加のリクエストを送ったりしない。
 *
 * 【未検証】以下のセレクタは Shopify の一般的な構造に基づく推定で、
 * 実サイトの商品ページでは動作確認していない。読み取れない場合は stock:'unknown'(確認が必要)になる。
 */
export const OPERATOR_PERMISSION: Capabilities = {
  autoMonitor: false,
  autoCart: false,
  autoCheckout: false,
};

const SOLD_OUT = /sold\s*out|out\s*of\s*stock|売り切れ|売切|在庫切れ|品切れ|完売/i;

export const MellojoyAdapter: SiteAdapter = {
  id: 'mellojoy',
  label: 'MellojoyJapan(通知・表示補助のみ)',
  capabilities: OPERATOR_PERMISSION,

  matches(url) {
    return url.protocol === 'https:' && url.hostname === 'www.mellojoyjapan.com';
  },

  productKey(url) {
    const m = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?products\/([^/?#]+)/i.exec(url.pathname);
    return m ? decodeURIComponent(m[1] as string) : null;
  },

  parse(doc, url): PageSnapshot {
    const p = url.pathname;
    let kind: PageKind = 'unknown';
    if (/^\/(customer_authentication|account\/login|account\/register)/.test(p)) kind = 'login';
    else if (/^\/(throttle|checkpoint)/.test(p)) kind = 'queue';
    else if (doc.querySelector('iframe[src*="hcaptcha"], iframe[src*="recaptcha"]')) kind = 'blocked';
    else if (/^\/cart/.test(p)) kind = 'cart';
    else if (/\/checkouts\//.test(p)) kind = 'checkout';
    else if (this.productKey(url)) kind = 'product';

    const snap: PageSnapshot = { kind };
    if (kind !== 'product') return snap;

    const key = this.productKey(url);
    if (key) snap.productKey = key;

    const h1 = doc.querySelector('h1');
    if (h1?.textContent) snap.title = h1.textContent.trim();

    const form = doc.querySelector('form[action*="/cart/add"]');
    const btn = form?.querySelector<HTMLButtonElement>('button[type="submit"], button[name="add"], input[type="submit"]');
    let stock: StockReading = 'unknown';
    if (btn) {
      const label = (btn.textContent ?? (btn as unknown as HTMLInputElement).value ?? '').trim();
      stock = btn.disabled || SOLD_OUT.test(label) ? 'out' : 'in';
    }
    snap.stock = stock;

    const priceMeta = doc.querySelector('meta[property="og:price:amount"], meta[property="product:price:amount"]');
    const raw = priceMeta?.getAttribute('content')?.replace(/[^\d.]/g, '');
    if (raw) {
      const n = Number(raw);
      if (Number.isFinite(n)) snap.price = n;
    }
    return snap;
  },

  addToCart(_doc, _quantity) {
    // 運営者の許諾がないため実行しない。
    return false;
  },

  checkoutUrl() {
    return null;
  },
};
