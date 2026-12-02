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
}

export interface Settings {
  /** 販売開始時刻 "HH:mm" (日本時間) */
  saleTime: string;
  /** 対象曜日 0=日 ... 6=土 (日本時間) */
  days: number[];
  /** 販売開始の何分前に通知するか (0 で無効) */
  leadMinutes: number;
  notifyLead: boolean;
  notifyStock: boolean;
  soundEnabled: boolean;
}

export type RunMode = 'live' | 'demo';

export interface RunState {
  running: boolean;
  mode: RunMode;
  status: StockStatus;
  startedAt: number | null;
  /** 次回の販売開始予定 (epoch ms)。デモでは null */
  nextSaleAt: number | null;
  lastError: ErrorCode | null;
}

export type PageKind =
  | 'product'
  | 'cart'
  | 'checkout'
  | 'queue'
  | 'payment'
  | 'login'
  | 'blocked' // CAPTCHA・アクセス制限など
  | 'error' // サーバーエラー等
  | 'unknown';

export type StockReading = 'in' | 'out' | 'ended' | 'unknown';

export interface PageSnapshot {
  kind: PageKind;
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
