import type { Product, Settings } from '../types';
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
  p: Pick<Product, 'id' | 'url' | 'name' | 'quantity' | 'maxPrice'>,
  existing: Product[],
  extensionOrigin?: string,
): ValidationResult {
  const errors: Record<string, string> = {};
  const urlErr = validateUrl(p.url, extensionOrigin);
  if (urlErr) errors['url'] = urlErr;
  else if (isDuplicate(p, existing)) errors['url'] = 'このURLはすでに登録されています';
  if (!p.name.trim()) errors['name'] = '商品名を入力してください';
  else if (p.name.length > 80) errors['name'] = '商品名は80文字以内にしてください';
  if (!Number.isInteger(p.quantity) || p.quantity < 1 || p.quantity > 99)
    errors['quantity'] = '数量は1〜99の整数で入力してください';
  if (p.maxPrice !== null && (!Number.isFinite(p.maxPrice) || p.maxPrice < 1 || p.maxPrice > 10_000_000))
    errors['maxPrice'] = '価格上限は1以上の数値で入力してください(空欄なら上限なし)';
  return { ok: Object.keys(errors).length === 0, errors };
}

export function validateSettings(s: Settings): ValidationResult {
  const errors: Record<string, string> = {};
  if (!parseTime(s.saleTime)) errors['saleTime'] = '時刻は 12:00 のように入力してください';
  if (s.days.length === 0) errors['days'] = '曜日を1つ以上選んでください';
  if (!Number.isInteger(s.leadMinutes) || s.leadMinutes < 0 || s.leadMinutes > 120)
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
      };
    }
    return { settings, product };
  } catch {
    return null;
  }
}
