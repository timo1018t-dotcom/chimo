import type { Capabilities, PageSnapshot } from '../types';

/**
 * サイト固有の処理はすべてアダプターに閉じ込める。
 * core/ はこのインターフェースだけを知っていればよい。
 */
export interface SiteAdapter {
  readonly id: string;
  readonly label: string;
  /**
   * このサイトで有効な機能。運営者の許諾が確認できていない機能は false のまま。
   * false の機能は core 側で実行されない(decide() が notifyManual を返す)。
   */
  readonly capabilities: Capabilities;
  matches(url: URL): boolean;
  /** 商品URLから商品を識別するキーを取り出す */
  productKey(url: URL): string | null;
  /** 現在のページの状態を読み取る(読み取りのみ。ネットワークアクセスはしない) */
  parse(doc: Document, url: URL): PageSnapshot;
  /** 数量を設定して「カートに追加」を押す。成功したら true。ボタンが見つからなければ false */
  addToCart(doc: Document, quantity: number): boolean;
  /** チェックアウトページへ移動するURL(許諾された場合のみ使う) */
  checkoutUrl(url: URL): string | null;
}
