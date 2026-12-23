import type { Product, ProductItem, Settings } from '../types';
import { productItems, applyItems } from './itemdraft';

/**
 * 名前付きの購入設定プリセット(この端末の中だけ)。
 * 入れるもの: 商品(URL・商品名・種類・数量・本命/予備・並び順)・価格上限・販売時刻。
 * 入れないもの: 自動購入のオン/オフ(読み込んでも勝手にオンにしない)・秘密・通知の項目・ライセンス。
 */
export interface Preset {
  name: string;
  savedAt: string;
  url: string;
  maxPrice: number | null;
  saleTime: string;
  items: ProductItem[];
}

export const MAX_PRESETS = 10;
export const MAX_PRESET_NAME = 30;

const cleanItem = (x: unknown): ProductItem | null => {
  const o = x as Partial<ProductItem> | null;
  if (!o || typeof o.keyword !== 'string' || !Array.isArray(o.detail) || typeof o.quantity !== 'number' || !Number.isFinite(o.quantity)) return null;
  return {
    keyword: o.keyword,
    detail: o.detail.filter((d): d is string => typeof d === 'string'),
    quantity: o.quantity,
    ...(typeof o.url === 'string' && o.url ? { url: o.url } : {}),
    ...(typeof o.variantId === 'number' ? { variantId: o.variantId } : {}),
    ...(o.backup === true ? { backup: true } : {}),
  };
};

/** 保存してある内容から、正しい形のプリセットだけ残す(壊れたものは捨てる。知らない項目は落とす) */
export function validPresets(x: unknown): Preset[] {
  if (!Array.isArray(x)) return [];
  const out: Preset[] = [];
  for (const r of x) {
    const o = r as Partial<Preset> | null;
    if (!o || typeof o.name !== 'string' || !o.name.trim() || typeof o.url !== 'string' || typeof o.saleTime !== 'string' || !Array.isArray(o.items)) continue;
    if (o.maxPrice !== null && typeof o.maxPrice !== 'number') continue;
    const items = o.items.map(cleanItem).filter((i): i is ProductItem => i !== null);
    if (items.length === 0) continue;
    out.push({ name: o.name.trim().slice(0, MAX_PRESET_NAME), savedAt: typeof o.savedAt === 'string' ? o.savedAt : '', url: o.url, maxPrice: o.maxPrice ?? null, saleTime: o.saleTime, items });
  }
  return out.slice(0, MAX_PRESETS);
}

export type PresetResult = { ok: true; presets: Preset[] } | { ok: false; message: string };

/** いま保存してある商品・設定から、プリセットを作って入れる(同じ名前は上書き)。自動購入は入れない */
export function savePreset(presets: readonly Preset[], nameRaw: string, product: Product | null, settings: Pick<Settings, 'saleTime'>, savedAt: string): PresetResult {
  const name = nameRaw.trim().slice(0, MAX_PRESET_NAME);
  if (!name) return { ok: false, message: 'プリセットの名前を入れてください' };
  if (!product) return { ok: false, message: '商品が保存されていません。先に「設定を保存」してください' };
  const p: Preset = { name, savedAt, url: product.url, maxPrice: product.maxPrice, saleTime: settings.saleTime, items: productItems(product).map((i) => ({ ...i, detail: [...i.detail] })) };
  const exists = presets.some((x) => x.name === name);
  if (!exists && presets.length >= MAX_PRESETS) return { ok: false, message: `プリセットは${MAX_PRESETS}件までです。不要なものを削除してください` };
  return { ok: true, presets: exists ? presets.map((x) => (x.name === name ? p : x)) : [...presets, p] };
}

export const deletePreset = (presets: readonly Preset[], name: string): Preset[] => presets.filter((p) => p.name !== name);

/**
 * プリセットを、いまの設定に当てはめた結果を作る(保存や開始はしない)。
 * 自動購入は、いまの設定のまま(プリセットでは変えない)。無料版は、有料版限定の項目(URL・商品・数量・種類)を当てはめず、価格上限と時刻だけ。
 */
export function applyPreset(preset: Preset, current: { product: Product | null; settings: Settings }, free: boolean): { product: Product | null; settings: Settings } {
  const settings: Settings = { ...current.settings, saleTime: preset.saleTime };
  if (free) {
    return { product: current.product ? { ...current.product, maxPrice: preset.maxPrice } : current.product, settings };
  }
  const first = preset.items[0]!;
  const base: Product = {
    id: current.product?.id ?? 'p1',
    name: (first.keyword.split('\n')[0] || preset.name).slice(0, 80),
    url: preset.url,
    quantity: first.quantity,
    maxPrice: preset.maxPrice,
    enabled: true,
  };
  const product = applyItems(base, preset.items);
  if (preset.items.length >= 2) product.name = `${product.name} ほか${preset.items.length - 1}件`.slice(0, 80);
  return { product, settings };
}
