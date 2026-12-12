import type { Product } from '../types';

/**
 * 無料版・有料版(2026-12-12 の追加要件)。
 * - ライセンスの認証が済んでいない(未認証・無効・期限切れ)ときは無料版。スクリプトは共通で、無料版専用のキーは無い。
 * - 無料版の制限は、画面だけでなく、実行する商品の設定そのものに適用する(`freeProduct`)。
 *   監視するURLはお店のトップページに固定・商品名/詳細/複数のアイテムは使わない・個数は1個。価格の上限・販売開始時刻などは、そのまま。
 * - 無料版の商品の選び方: 「販売開始のあとに、トップページに新しく出た商品」(新着)。詳しくは docs/FREE_TIER.md。
 */
export type Tier = 'free' | 'paid';

/** 無料版で監視するページ(お店のトップページ。商品ページのURLとは別) */
export const FREE_TOP_URL = 'https://www.mellojoyjapan.com/';
/** 有料版の購入ページ(note の有料記事) */
export const PAID_PURCHASE_URL = 'https://note.com/famous_turkey257/n/nd6cfcf910207';
/** 無料版の個数 */
export const FREE_QUANTITY = 1;

/**
 * 保存してある設定(無ければ null)から、無料版で実際に使う設定を作る。保存してある設定は書き換えない
 * (有料版に切り替えたら、そのまま元の設定で動く)。
 */
export function freeProduct(saved: Product | null): Product {
  return {
    id: saved?.id ?? 'free',
    name: '新着の商品(無料版)',
    url: FREE_TOP_URL,
    quantity: FREE_QUANTITY,
    maxPrice: saved?.maxPrice ?? null,
    enabled: true,
    freePick: true,
  };
}

/** 無料版で、設定できない(有料版限定の)項目 */
export const PAID_ONLY_FIELDS = ['url', 'titleKeyword', 'optionKeywords', 'items', 'quantity'] as const;
