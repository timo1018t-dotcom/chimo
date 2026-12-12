import type {
  Capabilities,
  ErrorCode,
  FlowAction,
  FlowState,
  PageSnapshot,
  Product,
  StockStatus,
} from '../types';

/**
 * 購入フローの判断ロジック(純粋関数)。
 * DOM にも chrome.* にも依存しない。入力 → 次にやること、を返すだけ。
 * 「不明な状態では安全側に停止する」が基本方針。
 */

export interface DecideInput {
  snapshot: PageSnapshot;
  flow: FlowState;
  product: Product;
  caps: Capabilities;
  /** 対象商品を識別するキー(商品URLから取得) */
  productKey: string | null;
  now: number;
  /** 在庫検知から支払い画面引き渡しまでの上限(ms) */
  flowTimeoutMs: number;
  /** 順番待ち画面で待つ上限(ms)。順番待ち自体は回避しない */
  queueTimeoutMs: number;
}

export const DEFAULT_FLOW_TIMEOUT_MS = 60_000;
export const DEFAULT_QUEUE_TIMEOUT_MS = 30 * 60_000;

const stop = (code: ErrorCode, reason: string): FlowAction => ({ type: 'stop', code, reason });
const wait = (reason: string, status?: StockStatus): FlowAction =>
  status ? { type: 'wait', reason, status } : { type: 'wait', reason };

export function decide(input: DecideInput): FlowAction {
  const { snapshot: s, flow, product, caps, productKey, now } = input;

  if (flow.step === 'stopped' || flow.step === 'done') return wait('finished');
  if (!product.enabled) return wait('product_disabled');

  // --- 1. 引き渡し以降の安全停止系(どの段階でも最優先) --------------------
  if (s.kind === 'login') return stop('auth_required', '認証(ログイン)画面を検出しました');
  if (s.kind === 'blocked')
    return stop('access_restricted', 'アクセス制限またはCAPTCHAを検出しました');
  if (s.kind === 'error') return stop('server_error', 'サーバーエラー画面を検出しました');

  // --- 2. タイムアウト --------------------------------------------------------
  if (flow.detectedAt !== null && flow.step !== 'handoff') {
    const limit = flow.step === 'queued' ? input.queueTimeoutMs : input.flowTimeoutMs;
    const since = flow.step === 'queued' ? (flow.timestamps.T4 ?? flow.detectedAt) : flow.detectedAt;
    if (now - since > limit) return stop('timeout', '処理が制限時間を超えました');
  }

  switch (s.kind) {
    case 'product':
      return decideProduct(input);

    case 'cart':
      if (!flow.cartAttempted) return stop('unexpected_page', '想定外のカート画面です');
      if (s.cartHasOther) return stop('product_mismatch', 'カートに対象以外の商品があります');
      if (s.cartQuantity === undefined || s.cartQuantity < 1)
        return wait('cart_updating');
      if (s.cartQuantity > product.quantity)
        return stop('quantity_limit', '希望数量を超える商品がカートに入っています');
      return caps.autoCheckout ? { type: 'gotoCheckout' } : { type: 'notifyManual', reason: 'cart_ready' };

    case 'checkout':
      if (!flow.cartAttempted) return stop('unexpected_page', '想定外のチェックアウト画面です');
      if (
        product.maxPrice !== null &&
        s.total !== undefined &&
        s.total > product.maxPrice * product.quantity
      )
        return stop('price_exceeded', '合計金額が価格上限を超えています');
      // チェックアウト画面ではユーザー情報の入力・送信は一切行わない。ページの進行を待つ。
      return wait('checkout_reached');

    case 'queue':
      // 順番待ちは回避せず、そのまま待つ。
      return wait('queue');

    case 'payment':
      if (!flow.cartAttempted) return stop('unexpected_page', '想定外の支払い画面です');
      return { type: 'handoff' };

    case 'unknown':
    default:
      // ユーザーが関係ないページを見ているだけなら何もしない。
      // 購入フローの途中で想定外のページへ遷移したら停止する。
      if (flow.step === 'watching') return wait('not_target_page', 'waiting' as StockStatus);
      return stop('unexpected_page', '想定外の画面に遷移しました');
  }

  function decideProduct(i: DecideInput): FlowAction {
    const { snapshot: sn, flow: fl, product: p, caps } = i;

    if (productKey !== null && sn.productKey !== undefined && sn.productKey !== productKey) {
      // 待機中に別の商品を閲覧しているだけなら何もしない。購入処理の途中なら停止する。
      if (fl.step === 'watching' && !fl.cartAttempted) return wait('not_target_page', 'waiting');
      return stop('product_mismatch', '登録した商品と異なるページです');
    }

    if (sn.stock === 'ended') return stop('sale_ended', '販売が終了しています');
    if (sn.stock === 'out') {
      // カート追加後に商品ページへ戻ってきた場合は想定外
      if (fl.cartAttempted) return stop('unexpected_page', '処理中に在庫なし表示になりました');
      return wait('out_of_stock', 'out_of_stock');
    }
    if (sn.stock === undefined || sn.stock === 'unknown')
      return wait('structure_unknown', 'needs_check');

    // --- 在庫あり ---
    if (p.maxPrice !== null && sn.price !== undefined && sn.price > p.maxPrice)
      return stop('price_exceeded', `価格が上限(${p.maxPrice}円)を超えています`);
    // 自動で進める場合は価格が読めないと安全に判断できないので止める。
    // 通知だけの場合は購入するのはユーザー自身なので、価格が読めなくても通知する。
    if (caps.autoMonitor && p.maxPrice !== null && sn.price === undefined)
      return wait('price_unknown', 'needs_check');
    if (sn.maxPerOrder !== undefined && p.quantity > sn.maxPerOrder)
      return stop('quantity_limit', `購入上限(${sn.maxPerOrder}点)を超える数量が設定されています`);

    if (!caps.autoMonitor) return { type: 'notifyManual', reason: 'in_stock_manual' };

    if (fl.cartAttempted) {
      // クリック済み。二重にカート追加はしない。反映を待つ。
      // チェックアウトへ直行せず、必ずカートページで中身(商品・数量)を確認する
      if (sn.cartQuantity !== undefined && sn.cartQuantity >= 1 && caps.autoCheckout)
        return { type: 'gotoCart' };
      return wait('cart_pending');
    }

    if (fl.step === 'watching' || fl.step === 'detected') return { type: 'confirm' };
    if (!caps.autoCart) return { type: 'notifyManual', reason: 'in_stock_manual' };
    return { type: 'addToCart' };
  }
}

export function newFlow(runId: string): FlowState {
  return {
    runId,
    step: 'watching',
    cartAttempted: false,
    detectedAt: null,
    timestamps: {},
    stopCode: null,
  };
}
