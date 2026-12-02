import { bootContent } from '../../src/content/boot';
import { getCart, getConfig } from './state';

export const $ = <T extends HTMLElement = HTMLElement>(sel: string): T => {
  const el = document.querySelector<T>(sel);
  if (!el) throw new Error(`missing element: ${sel}`);
  return el;
};

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export const yen = (n: number) => `¥${n.toLocaleString('ja-JP')}`;

/** 構造変化モードでは読み取り用の属性名を変える(拡張機能が読めなくなる状況を再現) */
export const attr = (name: string): string => (getConfig().structureChanged ? `data-x-${name}` : `data-sa-${name}`);

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

export function header(): string {
  const cart = getCart();
  return `
  <div class="banner">これは Stock Assist の練習用「模擬ECサイト」です。実在のお店ではなく、決済も行われません。</div>
  <header class="top">
    <a class="brand" href="index.html">模擬ストア</a>
    <nav>
      <a href="index.html">商品一覧</a>
      <a href="cart.html">カート (<span ${attr('cart-count')}="${cart.qty}">${cart.qty}</span>)</a>
      <a href="admin.html" class="muted">模擬サイト設定</a>
    </nav>
  </header>`;
}

export function mount(html: string): void {
  $('#app').innerHTML = header() + `<main>${html}</main>`;
}

/** 描画が終わってから拡張機能の購入アシストを起動する(拡張機能ページ上でも動くよう同じ処理を呼ぶ) */
export function boot(): void {
  void bootContent();
}
