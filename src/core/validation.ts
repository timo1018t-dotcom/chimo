import { findAdapter } from '../adapters';
import { parseKeywordLines } from './text';
import type { Product, ProductItem, Settings } from '../types';
import { parseTime } from './scheduler';

export interface ValidationResult {
  ok: boolean;
  errors: Record<string, string>;
}

/** 許可するURL: https のみ。例外として、拡張機能内の模擬ECサイト(chrome-extension://)。 */
export function validateUrl(raw: string, extensionOrigin?: string): string | null {
  const text = raw.trim();
  if (!text) return '商品URLを入力してください';
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return 'URLの形式が正しくありません(例: https://example.com/products/xxx)';
  }
  if (u.protocol === 'https:') {
    if (u.username || u.password) return 'URLにユーザー名やパスワードを含めないでください';
    return null;
  }
  if (extensionOrigin && u.protocol === 'chrome-extension:') {
    try {
      // u.origin は環境によって "null" になるため、プロトコルとホスト(拡張機能ID)で比較する
      if (u.host === new URL(extensionOrigin).host) return null;
    } catch {
      /* fallthrough */
    }
  }
  return 'https:// で始まるURLのみ登録できます';
}

/** 重複判定用に URL を正規化(ハッシュ・末尾スラッシュ・トラッキング系クエリを除去) */
export function normalizeUrl(raw: string): string {
  try {
    const u = new URL(raw.trim());
    u.hash = '';
    const drop = [...u.searchParams.keys()].filter((k) => /^(utm_|fbclid|gclid|ref$)/i.test(k));
    for (const k of drop) u.searchParams.delete(k);
    u.searchParams.sort();
    const path = u.pathname.length > 1 ? u.pathname.replace(/\/+$/, '') : u.pathname;
    return `${u.origin.toLowerCase()}${path}${u.search}`;
  } catch {
    return raw.trim();
  }
}

export function isDuplicate(candidate: Pick<Product, 'id' | 'url'>, existing: Product[]): boolean {
  const n = normalizeUrl(candidate.url);
  return existing.some((p) => p.id !== candidate.id && normalizeUrl(p.url) === n);
}

export function validateProduct(
  p: Pick<Product, 'id' | 'url' | 'name' | 'quantity' | 'maxPrice'> & Partial<Pick<Product, 'titleKeyword' | 'optionKeywords' | 'items' | 'firstScope' | 'variantId'>>,
  existing: Product[],
  extensionOrigin?: string,
): ValidationResult {
  const errors: Record<string, string> = {};
  const urlErr = validateUrl(p.url, extensionOrigin);
  if (urlErr) errors['url'] = urlErr;
  else if (isDuplicate(p, existing)) errors['url'] = 'このURLはすでに登録されています';
  else {
    // 対応しているお店では、商品ページのURLだけを登録できる(トップページや一覧ページでは、在庫を読み取れず、何も起きない)
    const adapter = findAdapter(p.url);
    if (adapter && adapter.id !== 'mock-store' && !(p.titleKeyword ?? '').trim()) {
      try {
        if (adapter.productKey(new URL(p.url)) === null)
          errors['url'] =
            'お店のトップページのURLを入れるときは、下の「商品名」も入れてください(商品名を含む商品を、一覧から探して開きます)。商品ページのURLなら、商品名は空でも使えます';
      } catch {
        /* URLの形式エラーは上で出ている */
      }
    }
  }
  const tk = parseKeywordLines(p.titleKeyword ?? '');
  if (tk.some((k) => k.length > 60)) errors['titleKeyword'] = '商品名は、1行60文字以内にしてください';
  if ((p.optionKeywords ?? []).some((k) => k.length > 60)) errors['optionKeywords'] = '種類のキーワードは1つ60文字以内にしてください';
  if (!p.name.trim()) errors['name'] = '商品名を入力してください';
  else if (p.name.length > 80) errors['name'] = '商品名は80文字以内にしてください';
  if (!Number.isInteger(p.quantity) || p.quantity < 1 || p.quantity > 99)
    errors['quantity'] = '数量は1〜99の整数で入力してください';
  if (p.maxPrice !== null && (!Number.isFinite(p.maxPrice) || p.maxPrice < 1 || p.maxPrice > 10_000_000))
    errors['maxPrice'] = '価格上限は1以上の数値で入力してください(空欄なら上限なし)';
  if (p.firstScope !== undefined && p.firstScope !== 'wanted' && p.firstScope !== 'all') errors['firstScope'] = '初回商品の範囲が正しくありません';
  else if (p.firstScope === 'all' && !errors['url']) {
    const adapter = findAdapter(p.url);
    let isPage = false;
    try {
      isPage = !!adapter && adapter.productKey(new URL(p.url)) !== null;
    } catch {
      isPage = false;
    }
    if (!adapter || !adapter.queueAddItems) errors['firstScope'] = '「一覧の全商品」は、このお店では使えません';
    else if (isPage) errors['firstScope'] = '「一覧の全商品」は、お店のトップページ(一覧)のURLのときだけ使えます';
    else if (!(p.titleKeyword ?? '').trim() && !p.variantId) errors['firstScope'] = '「一覧の全商品」でも、希望の商品(商品名)の指定は必要です(希望品を優先し、あとで希望品に入れ替えます)';
  }
  if (p.items !== undefined && !errors['url']) {
    const e = validateItems(p.items, p.url, extensionOrigin);
    if (e) errors['items'] = e;
  }
  return { ok: Object.keys(errors).length === 0, errors };
}

/** 複数のアイテムの上限 */
export const MAX_ITEMS = 10;

/**
 * 複数のアイテム(2つ以上)の確認。問題があれば、利用者に見せる説明を返す。
 * 商品ページのURLは、登録したお店と同じお店の商品ページだけ。一覧ページを読まないお店(ちいかわマーケット)は、すべてのアイテムに商品ページのURLが必要。
 */
export function validateItems(items: ProductItem[], shopUrl: string, extensionOrigin?: string): string | null {
  if (!Array.isArray(items) || items.length < 2) return 'アイテムは2つ以上のときだけ登録できます';
  if (items.length > MAX_ITEMS) return `アイテムは${MAX_ITEMS}個までです`;
  const shop = findAdapter(shopUrl);
  for (const [i, it] of items.entries()) {
    const no = `${i + 1}つ目のアイテム`;
    if (it?.backup === true) {
      if (i === 0) return `${no}: 1つ目は本命にしてください(予備は、2つ目以降の、本命のすぐ下に置きます)`;
      if (items[i - 1]?.backup === true) return `${no}: 予備は、本命1つに1つまでです(予備のすぐ下には置けません)`;
    }
    const kws = parseKeywordLines(it?.keyword ?? '');
    if (kws.some((k) => k.length > 60)) return `${no}: 商品名は、1行60文字以内にしてください`;
    if (!Array.isArray(it?.detail) || it.detail.length > 10 || it.detail.some((d) => typeof d !== 'string' || d.length > 60)) return `${no}: 詳細は10個まで・1つ60文字以内にしてください`;
    if (!Number.isInteger(it.quantity) || it.quantity < 1 || it.quantity > 99) return `${no}: 個数は1〜99の整数で入力してください`;
    if (it.variantId !== undefined && !(Number.isSafeInteger(it.variantId) && it.variantId > 0)) return `${no}: 種類IDが正しくありません`;
    let isProductPage = false;
    if (it.url !== undefined && it.url !== '') {
      const ue = validateUrl(it.url, extensionOrigin);
      if (ue) return `${no}: ${ue}`;
      const a = findAdapter(it.url);
      if (!a || !shop || a.id !== shop.id) return `${no}: 商品ページのURLは、上で登録したお店の商品ページにしてください`;
      try {
        isProductPage = a.productKey(new URL(it.url)) !== null;
      } catch {
        isProductPage = false;
      }
      if (!isProductPage) return `${no}: 商品ページのURLを入れてください(一覧ページのURLは、いちばん上のURLの欄へ)`;
    }
    if (!isProductPage && kws.length === 0) return `${no}: 商品名か、商品ページのURLを入れてください`;
    if (!isProductPage && shop?.fastPath?.productOnly) return `${no}: このお店では、どのアイテムにも商品ページのURLが必要です(商品ページを開いて「いま開いている商品ページをアイテムに追加」)`;
  }
  return null;
}

export function validateSettings(s: Settings): ValidationResult {
  const errors: Record<string, string> = {};
  if (!parseTime(s.saleTime)) errors['saleTime'] = '時刻は 12:00 のように入力してください';
  if (s.days.length === 0) errors['days'] = '曜日を1つ以上選んでください';
  // 通知の項目はモバイル版では廃止(保存しない)。ある場合(Chrome 拡張)だけ確かめる。
  if (s.leadMinutes !== undefined && (!Number.isInteger(s.leadMinutes) || s.leadMinutes < 0 || s.leadMinutes > 120))
    errors['leadMinutes'] = '事前通知は0〜120分で指定してください';
  return { ok: Object.keys(errors).length === 0, errors };
}

/** インポートされた設定ファイルを検証・整形する。不正なら null */
export function parseImport(json: string): { settings: Settings; product: Product | null } | null {
  try {
    const raw = JSON.parse(json) as Record<string, unknown>;
    if (raw['app'] !== 'stock-assist') return null;
    const s = raw['settings'] as Partial<Settings> | undefined;
    if (!s) return null;
    const settings: Settings = {
      saleTime: String(s.saleTime ?? '12:00'),
      days: Array.isArray(s.days) ? s.days.map(Number).filter((d) => d >= 0 && d <= 6) : [0, 1, 2, 3, 4, 5, 6],
      leadMinutes: Number(s.leadMinutes ?? 5),
      notifyLead: s.notifyLead !== false,
      notifyStock: s.notifyStock !== false,
      soundEnabled: s.soundEnabled !== false,
      // 設定ファイルの読み込みで、自動購入が勝手にオンにならないよう、明示的に true のときだけ有効にする
      autoPurchase: s.autoPurchase === true,
    };
    if (!validateSettings(settings).ok) return null;
    let product: Product | null = null;
    const p = raw['product'] as Partial<Product> | null | undefined;
    if (p && typeof p === 'object') {
      product = {
        id: String(p.id ?? 'p1'),
        name: String(p.name ?? ''),
        url: String(p.url ?? ''),
        quantity: Number(p.quantity ?? 1),
        maxPrice: p.maxPrice === null || p.maxPrice === undefined ? null : Number(p.maxPrice),
        enabled: p.enabled !== false,
        ...(typeof p.titleKeyword === 'string' && parseKeywordLines(p.titleKeyword).length > 0 ? { titleKeyword: parseKeywordLines(p.titleKeyword).map((k) => k.slice(0, 60)).join('\n') } : {}),
        ...(Array.isArray(p.optionKeywords) && p.optionKeywords.length > 0
          ? { optionKeywords: p.optionKeywords.map((k) => String(k).trim().slice(0, 60)).filter(Boolean).slice(0, 10) }
          : {}),
        ...(Number.isSafeInteger(Number(p.variantId)) && Number(p.variantId) > 0 ? { variantId: Number(p.variantId) } : {}),
        ...(p.firstScope === 'all' ? { firstScope: 'all' as const } : {}),
      };
    }
    return { settings, product };
  } catch {
    return null;
  }
}
