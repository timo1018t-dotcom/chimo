import type { Capabilities, PageSnapshot } from '../types';

/**
 * 選択肢の選択結果。
 *  - no_options: 選択肢がないページ(そのまま進む)
 *  - already:    選びたいものが、すでに選ばれている
 *  - selected:   選びたいものを選んだ(ページが切り替わるのを少し待つ)
 *  - none:       選択肢はあるが、選びたいものが、いま選べない(売り切れ・見つからない)
 */
export interface OptionResult {
  status: 'no_options' | 'already' | 'selected' | 'none';
  label?: string;
}

export interface ReloadPolicy {
  /** 販売開始の時刻から、この時間(ms)のあいだだけ再読み込みする */
  windowMs: number;
  /** 再読み込みの間隔(ms)。実際には少しばらつかせる */
  intervalMs: number;
  /** 再読み込みの最大回数 */
  maxAttempts: number;
}

/** 高速モード(裏で、少ない通信で、商品を探してカートに入れる)を使う条件(任意) */
export interface FastPathPolicy {
  /** 販売開始の時刻から、この時間(ms)のあいだだけ */
  windowMs: number;
  /**
   * 確認の間隔(ms)。maxInFlight が1(既定)なら、確認の始まりから数え、前の確認が終わるのを待つ。
   * 2以上なら、前の確認の返事を待たずに、この間隔で次の確認を始める(重なるのは maxInFlight 本まで)。
   */
  intervalMs: number;
  /** 同時に進めてよい確認の数(既定 1) */
  maxInFlight?: number;
  /**
   * true なら、登録したURLが商品ページのときだけ高速モードを使う(一覧ページは読まない)。
   * 一覧ページが重いお店で、お店への通信を増やさないため(ちいかわマーケット版)。省略時 false(これまでどおり)。
   */
  productOnly?: boolean;
  /**
   * 販売開始の時刻から、この時間(ms)たってから確認を始める(それまでは、お店に何も読みに行かない)。
   * 商品が一覧に出るのは毎日おおむね販売開始の約8秒後のため、その前の空振りの読み込みを減らす(v1.6.0・所有者の指示)。省略時 0。
   */
  startDelayMs?: number;
}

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
  /**
   * 利用者が設定で「自動購入」をオンにしたときだけ有効になる機能(任意)。
   * 運営者の許諾がないサイトでは、利用者が自分の責任で明示的にオンにしたときに限って使う。
   */
  readonly automationCapabilities?: Capabilities;
  /**
   * 在庫が出ていないとき、販売開始の直後だけ、利用者が開いている商品ページを再読み込みする条件(任意)。
   * 別のページへのアクセスや、回数・間隔を超えた再読み込みは行わない。
   */
  readonly reload?: ReloadPolicy;
  /** 高速モード。自動購入がオンのとき、販売開始の直後に、まずこちらを使う */
  readonly fastPath?: FastPathPolicy;
  /** 商品ページの選択肢(種類)を、キーワードの優先順に選ぶ(任意) */
  selectOption?(doc: Document, keywords: string[]): OptionResult;
  /** 原因の特定のための、ページの読み取り状況の説明(診断ログと診断情報に使う。個人情報は含めない) */
  describe?(doc: Document, url: URL): string[];
  matches(url: URL): boolean;
  /** 商品URLから商品を識別するキーを取り出す */
  productKey(url: URL): string | null;
  /** 現在のページの状態を読み取る(読み取りのみ。ネットワークアクセスはしない) */
  parse(doc: Document, url: URL): PageSnapshot;
  /** 数量を設定して「カートに追加」を押す。成功したら true。ボタンが見つからなければ false */
  addToCart(doc: Document, quantity: number): boolean | Promise<boolean>;
  /** カートページのURL(許諾された場合のみ使う)。チェックアウトの前に中身を確認するために経由する */
  cartUrl(url: URL): string | null;
  /** チェックアウトページへ移動するURL(許諾された場合のみ使う) */
  checkoutUrl(url: URL): string | null;
  /**
   * 指定の種類・数量だけで、チェックアウトを直接開くURL(Shopify のカートのリンク `/cart/<種類ID>:<数量>`)。
   * 高速モードで使う。カートに入れる・確かめる通信を省ける。対応しないサイトは省略する。
   */
  directCheckoutUrl?(url: URL, variantId: number, quantity: number): string | null;
  /**
   * 商品データ(`/products/<名前>.js` の JSON)から、1会計あたりの購入上限を読む(任意)。読めなければ null。
   * 高速モードで、希望数量が上限を超えるときに、上限まで減らすために使う(上限を超える注文はしない)。
   */
  maxPerOrderFromData?(json: unknown): number | null;
  /**
   * true なら、希望数量がお店の購入上限(ページ・商品データに出ているもの)を超えるとき、止まらずに上限まで減らして進む。
   * 省略時 false(これまでどおり、上限を超える数量なら止まる)。
   */
  capQuantityToLimit?: boolean;
  /**
   * true なら、複数のアイテム(2つ以上)は、カートのリンクではなく、お店のカートに入れてからチェックアウトへ進む。
   * チェックアウトの順番待ち(待機列)の画面になったら、その画面のまま、残りのアイテムが出たらカートに足す(v1.6.3)。
   * 順番待ちは飛ばさない(並んだまま、カートの中身を増やすだけ)。省略時 false(カートのリンクで開く)。
   */
  queueAddItems?: boolean;
}
