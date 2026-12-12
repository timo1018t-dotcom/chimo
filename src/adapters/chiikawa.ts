import type { Capabilities, PageSnapshot, StockReading } from '../types';
import { MellojoyAdapter } from './mellojoy';
import type { FastPathPolicy, ReloadPolicy, SiteAdapter } from './types';

/**
 * ちいかわマーケット(chiikawamarket.jp・Shopify・Dawn 系のテーマ)用アダプター。
 *
 * お店の作り(2026-12-12 に、手動の読み込みで確認):
 *  - 発売日ごとの一覧(/collections/20261218 など)に、発売前から商品が「販売開始前」で並ぶ。商品ページも開ける。
 *  - 商品ページの購入フォーム(`form[data-type="add-to-cart-form"]`)の hidden `name=id` に、発売前から種類IDが入っている。
 *    発売前は、購入ボタンの代わりに `.btn-preopen`(「12/18(金)11時 販売開始予定」)が出る。分割払いの案内用のフォーム
 *    (id に installment を含む)も `/cart/add` を持つので、そちらは使わない。
 *  - 購入上限は、ページの `.quantity_limit`(「※1会計につき1個まで購入可」)と、商品データの tags(「1個/1会計」)にある。
 *  - 一覧ページは重い(商品の並びの部分だけで約460KB)。そのため高速モードは、商品ページのデータ(.js)だけを確かめる(productOnly)。
 *  - 一覧の商品の枠に「カートに追加」のボタンは無い。
 *
 * 一覧・カート・ログイン・順番待ち・チェックアウトの見分け方は、Mellojoy 版と同じ(Shopify 共通)なので、そちらを使う。
 *
 * 行わないこと(Mellojoy 版と同じ): 支払いの確定・お客様情報の入力・CAPTCHA や順番待ちやアクセス制限を避けること
 * (出たら止まる)・購入上限を超える注文(超える数量は、上限まで減らす)。
 *
 * 【未検証】発売の瞬間のページの形(ボタンの出方)と、カートのリンク(`/cart/<種類ID>:<数量>`)は、実店舗では未確認。
 * ログインしていない状態では、販売中の商品でも「カートに入れる」が押せない表示だった(2026-12-12)。ログインして使う前提。
 */
export const OPERATOR_PERMISSION: Capabilities = {
  autoMonitor: false,
  autoCart: false,
  autoCheckout: false,
};

/** 利用者が設定で「自動購入」をオンにしたときだけ使う機能 */
export const USER_OPT_IN_AUTOMATION: Capabilities = {
  autoMonitor: true,
  autoCart: true,
  autoCheckout: true,
};

/** 販売開始から2分間だけ、約2秒おきに、最大60回(Mellojoy 版と同じ。人が更新ボタンを押すのと同じ程度) */
export const RELOAD_POLICY: ReloadPolicy = { windowMs: 120_000, intervalMs: 2_000, maxAttempts: 60 };

/**
 * 高速モード: 販売開始から20秒だけ、約0.5秒おきに、1本ずつ(前の返事を待ってから)、登録した商品ページのデータ(.js。数KB)を読む。
 * 一覧ページは読まない。買えるようになったら、カートのリンクでチェックアウトを直接開く。
 */
export const FAST_POLICY: FastPathPolicy = { windowMs: 20_000, intervalMs: 500, maxInFlight: 1, productOnly: true };

const SOLD_OUT = /sold\s*out|out\s*of\s*stock|売り切れ|売切|在庫切れ|品切れ|完売/i;
const PRE_OPEN = /販売開始前|販売開始予定/;
const LIMIT_TEXT = /1\s*会計につき\s*(\d{1,3})\s*(?:個|点|枚|セット)\s*まで/;
const LIMIT_TAG = /^(\d{1,3})\s*(?:個|点)\s*\/\s*1\s*会計$/;

/** 商品ページの購入フォーム(分割払いの案内用のフォームは除く) */
export function findProductForm(doc: Document): HTMLFormElement | null {
  const forms = [...doc.querySelectorAll<HTMLFormElement>('form[action*="/cart/add"]')];
  const usable = forms.filter((f) => !/installment/i.test(f.getAttribute('id') ?? '') && !f.classList.contains('installment'));
  return (
    usable.find((f) => f.getAttribute('data-type') === 'add-to-cart-form') ??
    usable.find((f) => f.querySelector('button[name="add"], button[type="submit"]')) ??
    null
  );
}

function findSubmit(form: HTMLFormElement | null): HTMLButtonElement | null {
  return form?.querySelector<HTMLButtonElement>('button[name="add"], button[type="submit"]') ?? null;
}

/** ページに出ている、1会計あたりの購入上限 */
export function pageLimit(doc: Document): number | undefined {
  const texts = [...doc.querySelectorAll('.quantity_limit')].map((e) => e.textContent ?? '');
  for (const t of [...texts, doc.querySelector('main')?.textContent ?? doc.body?.textContent ?? '']) {
    const m = LIMIT_TEXT.exec(t.replace(/\s+/g, ' '));
    if (m) {
      const n = Number(m[1]);
      if (Number.isSafeInteger(n) && n >= 1) return n;
    }
  }
  return undefined;
}

/** 発売前の表示(「販売開始予定」のボタンの代わり、または「販売開始前」の表示)があるか */
function isPreOpen(doc: Document): boolean {
  if (doc.querySelector('.btn-preopen')) return true;
  const info = doc.querySelector('.product__info-container, .product__info-wrapper, main');
  return PRE_OPEN.test(info?.textContent ?? '');
}

/** 「カートに入れる」を押した直後の記録(ページが切り替わらないテーマで、カートの反映を判断するため) */
let pendingAdd: { qty: number; at: number } | null = null;
/** テスト用 */
export function resetChiikawaState(): void {
  pendingAdd = null;
}
const CART_SETTLE_MS = 1500;

export const ChiikawaAdapter: SiteAdapter = {
  id: 'chiikawa',
  label: 'ちいかわマーケット',
  capabilities: OPERATOR_PERMISSION,
  automationCapabilities: USER_OPT_IN_AUTOMATION,
  reload: RELOAD_POLICY,
  fastPath: FAST_POLICY,
  capQuantityToLimit: true,

  matches(url) {
    return url.protocol === 'https:' && url.hostname === 'chiikawamarket.jp';
  },

  productKey(url) {
    const m = /^\/(?:collections\/[^/]+\/)?products\/([^/?#]+)/i.exec(url.pathname);
    if (!m) return null;
    try {
      return decodeURIComponent(m[1] as string);
    } catch {
      return m[1] as string;
    }
  },

  parse(doc, url): PageSnapshot {
    // ページの種類の見分け方・一覧・カートの読み方は Shopify 共通(Mellojoy 版)を使う。商品ページだけ、このお店の形で読む
    const base = MellojoyAdapter.parse.call(this, doc, url);
    if (base.kind !== 'product') return base;
    const snap: PageSnapshot = { kind: 'product' };
    const key = this.productKey(url);
    if (key) snap.productKey = key;
    const h1 = doc.querySelector('h1');
    if (h1?.textContent) snap.title = h1.textContent.trim();
    if (base.price !== undefined) snap.price = base.price;

    const form = findProductForm(doc);
    const btn = findSubmit(form);
    let stock: StockReading = 'unknown';
    if (btn) {
      const label = (btn.textContent ?? '').trim();
      stock = btn.disabled || btn.getAttribute('aria-disabled') === 'true' || SOLD_OUT.test(label) || PRE_OPEN.test(label) ? 'out' : 'in';
    } else if (isPreOpen(doc)) {
      stock = 'out'; // 発売前(まだ買えない)
    }
    snap.stock = stock;

    const lim = pageLimit(doc);
    if (lim !== undefined) snap.maxPerOrder = lim;

    if (pendingAdd && Date.now() - pendingAdd.at >= CART_SETTLE_MS) snap.cartQuantity = pendingAdd.qty;
    return snap;
  },

  addToCart(doc, quantity) {
    const form = findProductForm(doc);
    const btn = findSubmit(form);
    if (!form || !btn || btn.disabled) return false;
    let qty = form.querySelector<HTMLInputElement>('input[name="quantity"]');
    if (!qty && quantity > 1) {
      // 数量の入力欄が無いページでも、希望数量で送れるように(上限は、呼び出し側で守っている)
      qty = doc.createElement('input');
      qty.type = 'hidden';
      qty.name = 'quantity';
      form.appendChild(qty);
    }
    if (qty) {
      qty.value = String(quantity);
      qty.dispatchEvent(new Event('input', { bubbles: true }));
      qty.dispatchEvent(new Event('change', { bubbles: true }));
    }
    pendingAdd = { qty: quantity, at: Date.now() };
    btn.click();
    return true;
  },

  describe(doc, url) {
    const snap = this.parse(doc, url);
    const out = [`ページ=${snap.kind}`];
    if (snap.kind === 'listing') {
      const links = snap.links ?? [];
      out.push(`商品リンク=${links.length}件`);
      for (const l of links.slice(0, 6)) out.push(`・${l.text.slice(0, 40)}`);
      return out;
    }
    if (snap.kind === 'cart') {
      out.push(`カートの数量=${snap.cartQuantity ?? '読めない'}`, `別の商品=${snap.cartHasOther ? 'あり' : 'なし'}`);
      return out;
    }
    if (snap.kind !== 'product') return out;
    const form = findProductForm(doc);
    const btn = findSubmit(form);
    out.push(`購入フォーム=${form ? 'あり' : 'なし'}`);
    out.push(btn ? `購入ボタン=「${(btn.textContent ?? '').trim().slice(0, 12)}」${btn.disabled ? '(押せない)' : '(押せる)'}` : '購入ボタン=見つからない');
    out.push(`販売開始前の表示=${isPreOpen(doc) ? 'あり' : 'なし'}`);
    out.push(`購入上限=${snap.maxPerOrder ?? '表示なし'}`, `在庫の読み取り=${snap.stock ?? '-'}`, `価格=${snap.price ?? '読めない'}`);
    return out;
  },

  selectOption(doc, keywords) {
    // 選択肢(ラジオ・プルダウン)の選び方は Shopify 共通
    return (MellojoyAdapter.selectOption as NonNullable<SiteAdapter['selectOption']>).call(this, doc, keywords);
  },

  maxPerOrderFromData(json) {
    const tags = (json as { tags?: unknown } | null)?.tags;
    if (!Array.isArray(tags)) return null;
    for (const t of tags) {
      if (typeof t !== 'string') continue;
      const m = LIMIT_TAG.exec(t.trim());
      if (m) {
        const n = Number(m[1]);
        if (Number.isSafeInteger(n) && n >= 1) return n;
      }
    }
    return null;
  },

  cartUrl(url) {
    return `${url.origin}/cart`;
  },

  checkoutUrl(url) {
    return `${url.origin}/checkout`;
  },

  // Shopify の標準の「カートのリンク」。開くと、その種類・数量だけのチェックアウトになる
  directCheckoutUrl(url, variantId, quantity) {
    if (!Number.isSafeInteger(variantId) || variantId <= 0 || !Number.isSafeInteger(quantity) || quantity < 1) return null;
    return `${url.origin}/cart/${variantId}:${quantity}`;
  },
};
