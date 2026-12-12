// 製品の登録。製品を足すときは products/<id>.json を作って、ここに1行足す(名前・リンク・価格・投稿バンクは、すべて JSON 側)。
import type { ProductConfig } from './types.ts';
import stockAssist from '../products/stock-assist-mobile.json';
// import ticketAssist from '../products/ticket-assist-mobile.json';  // 将来

export const PRODUCTS: ProductConfig[] = [stockAssist as unknown as ProductConfig];
