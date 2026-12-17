import { normText } from '../core/text';
import type { Capabilities, PageKind, PageSnapshot, ProductLink, StockReading } from '../types';
import type { FastPathPolicy, ReloadPolicy, SiteAdapter } from './types';

/**
 * MellojoyJapan (Shopify) 用アダプター。
 *
 * 【規約上の扱い】docs/RESEARCH.md 参照。お店の利用規約 Section 12 はクロール/スクレイピングを禁止し、
 * 自動化ツールを許可する記載はない。運営者の書面許諾も確認できていない。
 * そのため、既定では「利用者が自分で開いたページの表示を読み取って通知する」補助だけが有効で、
 * 自動でカートに入れる・チェックアウトへ進む機能は、利用者が設定で明示的にオンにしたときだけ使う
 * (オンにすると、お店の規約に反する可能性があり、その責任は利用者にある。画面と文書に明記する)。
 *
 * 自動購入をオンにしても、次のことは行わない:
 *  - 支払いの確定、お客様情報・住所・カード情報の入力
 *  - CAPTCHA、アクセス制限、順番待ち、購入数量の制限を避けること(検出したら、その場で停止する)
 *  - 登録したお店のデータ(一覧・商品・カート)以外への、通信
 *  - 高速モードでも、販売開始から20秒を超える、細かい確認(そのあとは、約2秒おきの再読み込みだけ)
 *
 * 【未検証】以下のセレクタは Shopify の一般的な構造に基づく推定で、
 * 実サイトでは動作確認していない。読み取れない場合は stock:'unknown'(確認が必要)になり、
 * カートの中身を読めないときは、進まずに停止する。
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

/**
 * 販売開始の時刻から2分間だけ、約2秒おきに、最大60回。
 * 人が更新ボタンを押すのと同じ程度に絞る。商品ページ以外のページには行わない。
 */
export const RELOAD_POLICY: ReloadPolicy = { windowMs: 120_000, intervalMs: 2_000, maxAttempts: 60 };

/**
 * 高速モード: 販売開始から20秒だけ、約0.2秒おき(v1.5.3から、前の通信の返事を待たずに。同時に3本まで)に、裏でお店のデータを読み、
 * 見つかったらカートに入れてチェックアウトへ進む。20秒たっても買えなければ、上の再読み込みに切り替わる。
 */
// v1.5.3: 一覧ページだけを、0.2秒ごとに(前の返事を待たずに。同時に3本まで)読む。データ版は読まない(所有者の指示)
/**
 * 高速モード(v1.6.0・所有者の指示 12-14): 販売開始の1秒後(12:00:01)から、0.3秒ごとに一覧を読む(同時に3本まで)。
 * 開始は 6秒後(v1.6.0) → 5秒後(v1.6.2・所有者の指示 12-15) → 1秒後(v1.6.3・所有者の指示 12-17)。間隔は 0.4秒 → 0.3秒(v1.6.3・同じ指示)。
 * 止まったあとに開始し直したときは待たない(controller.runFastPath)。
 * 12-14 は 0.2秒ごと+12時ちょうどのカートリンクで、お店から制限(429)を受けた。商品が一覧に出るのは毎日約8秒後。
 */
export const FAST_POLICY: FastPathPolicy = { windowMs: 20_000, intervalMs: 300, maxInFlight: 3, startDelayMs: 1_000 };

const SOLD_OUT = /sold\s*out|out\s*of\s*stock|売り切れ|売切|在庫切れ|品切れ|完売/i;
const EMPTY_CART = /カートは(?:現在)?空|カートに商品がありません|cart\s+is\s+(?:currently\s+)?empty/i;
const ADD_LABEL = /カートに(?:追加|入れる)|add\s*to\s*(?:cart|bag)/i;
const BUY_NOW_LABEL = /今すぐ購入|buy\s*it\s*now|buy\s*now/i;
const BUY_NOW_SELECTOR = '.shopify-payment-button__button, button[data-shopify-buy-it-now], .shopify-payment-button button';
const labelOf = (b: Element): string => (b.tagName === 'INPUT' ? (b as HTMLInputElement).value : b.textContent ?? '').trim();
const cssEscape = (s: string): string => s.replace(/["\\]/g, '\\$&');

/** 「今すぐ購入」(Shopify の即時購入ボタン)。押せない状態のものも返す */
export function findBuyNowButton(doc: Document): HTMLButtonElement | null {
  const all = [...doc.querySelectorAll<HTMLButtonElement>(BUY_NOW_SELECTOR)].filter((b) => BUY_NOW_LABEL.test(b.textContent ?? ''));
  return all.find((b) => !b.disabled) ?? all[0] ?? null;
}

/**
 * 「カートに追加」のボタン。テーマによって、フォームの外に置かれたり、type が submit でなかったりするため、順に探す。
 *  1. フォーム内の送信ボタン(`type=submit`、`name=add`)
 *  2. フォーム内の、文言が「カートに追加」「売り切れ」などのボタン
 *  3. `form="フォームのid"` でフォームに結び付いた、フォーム外のボタン
 *  4. フォームの近く(3 階層まで上)の、文言が一致するボタン
 * 「今すぐ購入」のボタンは、ここでは返さない。
 */
export function findAddButton(doc: Document, form: Element | null): HTMLButtonElement | HTMLInputElement | null {
  if (!form) return null;
  const notBuyNow = (b: Element) => !b.closest('.shopify-payment-button');
  const labelOk = (b: Element) => ADD_LABEL.test(labelOf(b)) || SOLD_OUT.test(labelOf(b));
  const submit = [...form.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button[type="submit"], button[name="add"], input[type="submit"]')].find(notBuyNow);
  if (submit) return submit;
  const inForm = [...form.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input[type="button"]')].find((b) => notBuyNow(b) && labelOk(b));
  if (inForm) return inForm;
  // form.id は、フォーム内に name="id" の入力欄(Shopify の商品フォームにある)があると、その入力欄の要素に化ける。属性から読む
  const formId = form.getAttribute('id');
  if (formId) {
    const ext = doc.querySelector<HTMLButtonElement | HTMLInputElement>(`button[form="${cssEscape(formId)}"], input[form="${cssEscape(formId)}"]`);
    if (ext && notBuyNow(ext)) return ext;
  }
  let el: Element | null = form;
  for (let i = 0; i < 3 && el; i++) {
    el = el.parentElement;
    if (!el) break;
    const near = [...el.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input[type="submit"], input[type="button"]')].find((b) => notBuyNow(b) && labelOk(b));
    if (near) return near;
  }
  return null;
}

/** 「カートに追加」を押した直後の記録。商品ページ上でカートの反映を判断するために使う。 */
let pendingAdd: { qty: number; at: number } | null = null;
/** テスト用 */
export function resetMellojoyState(): void {
  pendingAdd = null;
}
const CART_SETTLE_MS = 1500;

const handleOf = (href: string): string | null => {
  const m = /\/products\/([^/?#]+)/i.exec(href);
  return m ? decodeURIComponent(m[1] as string) : null;
};

export const MellojoyAdapter: SiteAdapter = {
  id: 'mellojoy',
  label: 'MellojoyJapan',
  capabilities: OPERATOR_PERMISSION,
  automationCapabilities: USER_OPT_IN_AUTOMATION,
  reload: RELOAD_POLICY,
  fastPath: FAST_POLICY,
  // 複数のアイテム: カートに入れてからチェックアウトへ。順番待ちの間に、残りのアイテムを足す(v1.6.3。所有者の指示 12-17)
  queueAddItems: true,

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
    // 順番待ち: お店全体の待機列(/throttle/…)と、チェックアウトの待機列(/checkouts/…/throttle。12-14 に実機で到達)。決済の画面ではない
    else if (/^\/(throttle|checkpoint)/.test(p) || /^\/checkouts?\/.*\/(throttle|queue)(\/|$)/.test(p)) kind = 'queue';
    else if (doc.querySelector('iframe[src*="hcaptcha"], iframe[src*="recaptcha"]')) kind = 'blocked';
    else if (/^\/cart/.test(p)) kind = 'cart';
    // チェックアウト画面は、お客様情報の入力と決済の画面。ここから先は利用者自身が行うので「支払い画面(引き渡し)」として扱う。
    else if (/^\/checkouts?(\/|$)/.test(p)) kind = 'payment';
    else if (this.productKey(url)) kind = 'product';
    else if (/^(\/|\/(?:[a-z]{2}(?:-[a-z]{2})?\/?)?|\/collections(\/.*)?|\/search)$/i.test(p)) kind = 'listing';

    const snap: PageSnapshot = { kind };

    if (kind === 'listing') {
      // 商品へのリンクと、その周りの文字(商品名)を集める。商品名の一致の判定に使う。
      const seen = new Set<string>();
      const links: ProductLink[] = [];
      for (const a of doc.querySelectorAll<HTMLAnchorElement>('a[href*="/products/"]')) {
        let abs: string;
        try {
          abs = new URL(a.getAttribute('href') ?? '', url).toString();
        } catch {
          continue;
        }
        const key = new URL(abs).pathname;
        const own = (a.getAttribute('aria-label') ?? a.textContent ?? '').trim();
        const card = a.closest('li, article, .card, .grid__item, .card-wrapper')?.textContent ?? '';
        const text = `${own} ${card}`.replace(/\s+/g, ' ').trim().slice(0, 300);
        const prev = links.find((l) => new URL(l.href).pathname === key);
        if (prev) {
          if (text.length > prev.text.length) prev.text = text;
          continue;
        }
        if (seen.has(key)) continue;
        seen.add(key);
        links.push({ href: abs, text });
      }
      snap.links = links;
      return snap;
    }

    if (kind === 'cart') {
      const scope: ParentNode = doc.querySelector('form[action="/cart"], form[action$="/cart"]') ?? doc;
      const inputs = [...scope.querySelectorAll<HTMLInputElement>('input[name^="updates["], input[name="updates[]"]')];
      if (inputs.length > 0) {
        snap.cartQuantity = inputs.reduce((sum, i) => sum + (Math.max(0, Number(i.value)) || 0), 0);
      } else if (EMPTY_CART.test(doc.body?.textContent ?? '')) {
        snap.cartQuantity = 0;
      }
      const handles = new Set<string>();
      for (const a of scope.querySelectorAll<HTMLAnchorElement>('a[href*="/products/"]')) {
        const h = handleOf(a.getAttribute('href') ?? '');
        if (h) handles.add(h);
      }
      snap.cartHasOther = handles.size > 1;
      return snap;
    }

    if (kind !== 'product') return snap;

    const key = this.productKey(url);
    if (key) snap.productKey = key;

    const h1 = doc.querySelector('h1');
    if (h1?.textContent) snap.title = h1.textContent.trim();

    const form = doc.querySelector('form[action*="/cart/add"]');
    const btn = findAddButton(doc, form);
    let stock: StockReading = 'unknown';
    if (btn) {
      stock = btn.disabled || SOLD_OUT.test(labelOf(btn)) ? 'out' : 'in';
    } else if (form) {
      // 「カートに追加」のボタンが見つからないテーマでは、「今すぐ購入」が押せるかで、在庫を判断する
      const buy = findBuyNowButton(doc);
      if (buy) stock = buy.disabled ? 'out' : 'in';
    }
    snap.stock = stock;

    const priceMeta = doc.querySelector('meta[property="og:price:amount"], meta[property="product:price:amount"]');
    const raw = priceMeta?.getAttribute('content')?.replace(/[^\d.]/g, '');
    if (raw) {
      const n = Number(raw);
      if (Number.isFinite(n)) snap.price = n;
    }

    // 「カートに追加」を押したあと、ページが切り替わらないテーマでも先へ進めるよう、
    // 押してから少し待ったら、カートに入ったものとみなして、カートページで中身を確認する。
    if (pendingAdd && Date.now() - pendingAdd.at >= CART_SETTLE_MS) snap.cartQuantity = pendingAdd.qty;
    return snap;
  },

  addToCart(doc, quantity) {
    const form = doc.querySelector<HTMLFormElement>('form[action*="/cart/add"]');
    if (!form) return false;
    // 「今すぐ購入」が押せるなら、それを押して、カートを経由せず、直接チェックアウトへ進む。
    // 押せない・無いときは、「カートに追加」を押す。どちらも無い・押せないなら false。
    const buyNow = findBuyNowButton(doc);
    const add = findAddButton(doc, form);
    const target = buyNow && !buyNow.disabled ? buyNow : add && !add.disabled ? add : null;
    if (!target) return false;
    const qty = form.querySelector<HTMLInputElement>('input[name="quantity"]');
    if (qty) {
      qty.value = String(quantity);
      qty.dispatchEvent(new Event('input', { bubbles: true }));
      qty.dispatchEvent(new Event('change', { bubbles: true }));
    }
    pendingAdd = { qty: quantity, at: Date.now() };
    target.click();
    return true;
  },
  describe(doc, url) {
    const out: string[] = [];
    const snap = this.parse(doc, url);
    out.push(`ページ=${snap.kind}`);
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
    const form = doc.querySelector('form[action*="/cart/add"]');
    out.push(`購入フォーム=${form ? 'あり' : 'なし'}`);
    const add = findAddButton(doc, form);
    out.push(add ? `追加ボタン=「${labelOf(add).slice(0, 12)}」${add.disabled ? '(押せない)' : '(押せる)'}` : '追加ボタン=見つからない');
    const buy = [...doc.querySelectorAll<HTMLButtonElement>(BUY_NOW_SELECTOR)];
    out.push(`今すぐ購入=${buy.length === 0 ? 'なし' : buy.some((b) => !b.disabled) ? '押せる' : '押せない'}`);
    const radios = [...doc.querySelectorAll<HTMLInputElement>('form[action*="/cart/add"] input[type="radio"], variant-selects input[type="radio"], variant-radios input[type="radio"], fieldset input[type="radio"]')];
    if (radios.length > 0) {
      const names = radios.slice(0, 8).map((r) => {
        const label = (r.id ? doc.querySelector<HTMLLabelElement>(`label[for="${r.id.replace(/"/g, '\\"')}"]`) : null) ?? r.closest('label');
        return `${r.checked ? '●' : '○'}${r.disabled ? '×' : ''}${(label?.textContent ?? r.value).trim().slice(0, 14)}`;
      });
      out.push(`選択肢=${radios.length}個: ${names.join(' ')}`);
    } else {
      const sel = doc.querySelectorAll('form[action*="/cart/add"] select').length;
      out.push(`選択肢=${sel > 0 ? `プルダウン${sel}個` : 'なし'}`);
    }
    out.push(`在庫の読み取り=${snap.stock ?? '-'}`, `価格=${snap.price ?? '読めない'}`);
    return out;
  },
  selectOption(doc, keywords) {
    const ks = keywords.map(normText).filter(Boolean);
    const groups: { el: HTMLElement; text: string; avail: boolean; checked: boolean; pick: () => void }[] = [];
    const seen = new Set<Element>();
    for (const r of doc.querySelectorAll<HTMLInputElement>('form[action*="/cart/add"] input[type="radio"], variant-selects input[type="radio"], variant-radios input[type="radio"], fieldset input[type="radio"]')) {
      if (seen.has(r)) continue;
      seen.add(r);
      const label = (r.id ? doc.querySelector<HTMLLabelElement>(`label[for="${r.id.replace(/"/g, '\\"')}"]`) : null) ?? r.closest('label');
      const text = (label?.textContent ?? r.value ?? '').trim();
      const cls = `${r.className} ${label?.className ?? ''}`;
      groups.push({
        el: r,
        text,
        avail: !r.disabled && !/disabled|sold-?out|soldout/i.test(cls) && !SOLD_OUT.test(text),
        checked: r.checked,
        pick: () => (label ?? r).click(),
      });
    }
    if (groups.length === 0) {
      for (const s of doc.querySelectorAll<HTMLSelectElement>('form[action*="/cart/add"] select')) {
        for (const o of s.options) {
          groups.push({
            el: o,
            text: (o.textContent ?? '').trim(),
            avail: !o.disabled && !SOLD_OUT.test(o.textContent ?? ''),
            checked: o.selected,
            pick: () => {
              s.value = o.value;
              s.dispatchEvent(new Event('change', { bubbles: true }));
            },
          });
        }
      }
    }
    if (groups.length === 0) return { status: 'no_options' };
    for (const k of ks) {
      const hit = groups.find((g) => g.avail && normText(g.text).includes(k));
      if (!hit) continue;
      if (hit.checked) return { status: 'already', label: hit.text };
      hit.pick();
      return { status: 'selected', label: hit.text };
    }
    return { status: 'none' };
  },

  cartUrl(url) {
    return `${url.origin}/cart`;
  },

  checkoutUrl(url) {
    return `${url.origin}/checkout`;
  },

  // Shopify の標準の「カートのリンク」。開くと、その種類・数量だけのチェックアウトになる(カートに残っている商品は含まれない)
  directCheckoutUrl(url, variantId, quantity) {
    if (!Number.isSafeInteger(variantId) || variantId <= 0 || !Number.isSafeInteger(quantity) || quantity < 1) return null;
    return `${url.origin}/cart/${variantId}:${quantity}`;
  },
};
