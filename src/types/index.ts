/** 共通の型定義。サイト固有の型は含めない。 */

export type StockStatus =
  | 'unset' // 未設定
  | 'waiting' // 待機中
  | 'out_of_stock' // 在庫なし
  | 'in_stock' // 在庫あり
  | 'needs_check' // 確認が必要
  | 'ended' // 販売終了
  | 'error' // エラー
  | 'stopped'; // 停止中

export interface Product {
  id: string;
  name: string;
  url: string;
  /** 希望数量 */
  quantity: number;
  /** 価格上限(税込・1点あたり)。null なら上限なし */
  maxPrice: number | null;
  enabled: boolean;
  /**
   * 商品ページのURLが、販売開始のときに初めて発行される場合に使う。
   * 商品URLに、お店のトップページや一覧ページを登録し、このキーワードを含む商品を、販売開始のあとに、一覧から探して開く。
   * 1行に1つ(複数可)。上の行が優先。どれか1つを含む商品を開く。
   */
  titleKeyword?: string;
  /** 商品ページで選びたい種類(選択肢)のキーワード。上から優先。空なら、最初から選ばれているものを使う */
  optionKeywords?: string[];
  /**
   * 複数のアイテムを買うとき(2つ以上)。1つ目は、上の url・titleKeyword・optionKeywords・quantity と同じ内容。
   * 無い・1つだけなら、これまでどおり1つのアイテムとして動く。
   */
  items?: ProductItem[];
  /**
   * 商品カタログ(core/catalog.ts)から選んだ種類のID(有料版)。あれば、販売開始と同時に、その種類のカートリンクを1回だけ開く。
   * チェックアウトに着かなければ、いつもの方法(商品名で一覧から探す)に切り替える(v1.5.9)。
   */
  variantId?: number;
  /**
   * 初回商品の選択範囲(有料版・Mellojoy のみ。v1.6.4 候補)。
   * 無い・'wanted' は「希望商品のみ」(旧設定・既定)。'all' は「一覧の全商品」: 希望品が買えないときに限り、
   * 通常取得する商品一覧で購入可と確認できた最初の1種類を、1個だけ通常のチェックアウトに進める(希望品は上書きしない・希望品を優先)。
   */
  firstScope?: 'wanted' | 'all';
}

/** 買うもの1つ分(複数のアイテムを買うとき) */
export interface ProductItem {
  /** 商品名(1行に1つ。上が優先。どれか1つを含む商品)。商品ページのURLがあれば空でもよい */
  keyword: string;
  /** 詳細(種類・キャラクターなど)。上が優先。種類の名前、または商品名に含まれる言葉で探す。空なら、最初から選ばれているもの */
  detail: string[];
  /** 個数 */
  quantity: number;
  /** 商品ページのURL(任意)。あれば、一覧から探さずに、この商品のデータを確かめる */
  url?: string;
  /** 商品カタログ(core/catalog.ts)で選んだ種類のID。あれば、この種類だけを買う(ほかの種類には替えない)(v1.6.0) */
  variantId?: number;
  /**
   * true なら「予備」。すぐ上の本命の行に紐付き、本命が「明確に売り切れ」のときだけ代わりに買う。
   * 無い・false は本命(既定。旧設定はすべて本命)。1つ目は本命のみ。予備のあとに予備は続けられない(本命1つに予備は1つまで)。
   */
  backup?: boolean;
}

export interface Settings {
  /** 販売開始時刻 "HH:mm" (日本時間) */
  saleTime: string;
  /** 対象曜日 0=日 ... 6=土 (日本時間) */
  days: number[];
  /** 販売開始の何分前に通知するか (0 で無効) */
  leadMinutes?: number;
  notifyLead?: boolean;
  notifyStock?: boolean;
  soundEnabled?: boolean;
  /**
   * 本番のお店で、自動でカートに入れ、チェックアウト画面まで進める機能を使うか。
   * 既定は false(利用者が自分で、規約を確認したうえでオンにする)。
   * 支払いの確定と、お客様情報の入力は、この設定がオンでも行わない。
   */
  autoPurchase?: boolean;
}

export type RunMode = 'live' | 'demo';

export interface RunState {
  running: boolean;
  mode: RunMode;
  status: StockStatus;
  startedAt: number | null;
  /** 次回の販売開始予定 (epoch ms)。デモでは null */
  nextSaleAt: number | null;
  /** 直近で販売開始時刻になった時刻(epoch ms)。「販売開始」の表示に使う */
  lastSaleAt: number | null;
  lastError: ErrorCode | null;
  /** お店からアクセスを制限された(429 など)あと、この時刻(epoch ms)までは「開始」できない(v1.6.1) */
  blockedUntil?: number | null;
}

export type PageKind =
  | 'product'
  | 'listing' // お店のトップページ・一覧ページ(商品へのリンクが並ぶページ)
  | 'cart'
  | 'checkout'
  | 'queue'
  | 'payment'
  | 'login'
  | 'blocked' // CAPTCHA・アクセス制限など
  | 'error' // サーバーエラー等
  | 'unknown';

export type StockReading = 'in' | 'out' | 'ended' | 'unknown';

export interface ProductLink {
  /** 商品ページの絶対URL */
  href: string;
  /** リンクの周りに表示されている文字(商品名の一致の判定に使う) */
  text: string;
}

export interface PageSnapshot {
  kind: PageKind;
  /** 一覧ページに並んでいる商品へのリンク */
  links?: ProductLink[];
  /** 商品を識別するキー(URLから取得したもの) */
  productKey?: string;
  title?: string;
  stock?: StockReading;
  /** 1点あたりの価格(円) */
  price?: number;
  /** 1注文あたりの購入上限(ページに表示されている場合) */
  maxPerOrder?: number;
  /** カート内の対象商品の数量 */
  cartQuantity?: number;
  /** カート内に対象以外の商品があるか */
  cartHasOther?: boolean;
  /** 合計金額(円) */
  total?: number;
  /** 在庫が復活した時刻(epoch ms)。模擬サイトのみ提供する計測用の値(実店舗では取得できない) */
  restockedAt?: number;
}

export type FlowStep =
  | 'watching'
  | 'detected'
  | 'confirmed'
  | 'carted'
  | 'checkout'
  | 'queued'
  | 'handoff'
  | 'stopped'
  | 'done';

export interface Timestamps {
  T0?: number; // 模擬在庫復活
  T1?: number; // 在庫検知
  T2?: number; // 商品確認完了
  T3?: number; // カート追加完了
  T4?: number; // チェックアウト到達
  T5?: number; // 通知完了
}

export interface FlowState {
  runId: string;
  step: FlowStep;
  /** カート追加クリックを「実行しようとした」時点で true (二重処理防止の書き込み先行) */
  cartAttempted: boolean;
  detectedAt: number | null;
  timestamps: Timestamps;
  stopCode: ErrorCode | null;
}

export type ErrorCode =
  | 'auth_required'
  | 'access_restricted'
  | 'server_error'
  | 'sale_ended'
  | 'unexpected_page'
  | 'product_mismatch'
  | 'price_exceeded'
  | 'quantity_limit'
  | 'timeout'
  | 'structure_changed'
  | 'automation_disabled'
  | 'manual_stop'
  | 'internal';

export interface Capabilities {
  /** 在庫の自動監視(ページ内容の自動確認)を許可するか */
  autoMonitor: boolean;
  autoCart: boolean;
  autoCheckout: boolean;
}

export type FlowAction =
  | { type: 'wait'; reason: string; status?: StockStatus }
  | { type: 'confirm' }
  | { type: 'addToCart' }
  /** カートページへ移動して、カートの中身を確認する(チェックアウトの前に必ず経由する) */
  | { type: 'gotoCart' }
  | { type: 'gotoCheckout' }
  | { type: 'notifyManual'; reason: string }
  | { type: 'handoff' }
  | { type: 'stop'; code: ErrorCode; reason: string };

export interface LogEntry {
  /** ISO 8601 (UTC) */
  ts: string;
  /** JST 日付 yyyy-mm-dd */
  date: string;
  /** JST 時刻 HH:mm:ss.SSS */
  time: string;
  product: string;
  event: string;
  state: string;
  durationMs?: number;
  error?: string;
}

export interface MetricRecord {
  runId: string;
  ok: boolean;
  timestamps: Timestamps;
  stopCode?: ErrorCode;
}
