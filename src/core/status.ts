import { ERROR_GUIDE } from './errors';
import type { FlowState, Product, RunState } from '../types';

/**
 * 画面に出す「動作ステータス」(13種類)。色だけに頼らず、必ず文字(label)を併記する。
 *   グレー=停止中 / ブルー=待機中 / グリーン=正常・完了 / オレンジ=ユーザー操作待ち / レッド=エラー
 */
export type StatusKey =
  | 'unset'
  | 'waiting'
  | 'sale_started'
  | 'out_of_stock'
  | 'in_stock'
  | 'confirming'
  | 'cart'
  | 'checkout'
  | 'queue'
  | 'user_action'
  | 'done'
  | 'stopped'
  | 'error';

export type Tone = 'gray' | 'blue' | 'green' | 'orange' | 'red';

export interface StatusView {
  key: StatusKey;
  label: string;
  tone: Tone;
  /** 初心者向けの補足(次に何をすればよいか) */
  detail: string;
}

const V = (key: StatusKey, label: string, tone: Tone, detail: string): StatusView => ({ key, label, tone, detail });

export function statusView(run: RunState, flow: FlowState | null, product: Product | null, now: number): StatusView {
  if (!product) return V('unset', '未設定', 'gray', '「設定」で商品を登録してください。');

  if (!run.running) {
    if (flow?.step === 'done') return V('done', '完了', 'green', '支払い画面です。内容を確認して、ご自身で決済してください。');
    if (run.lastError && run.lastError !== 'manual_stop') {
      const g = ERROR_GUIDE[run.lastError];
      return V('error', 'エラー', 'red', `${g.title}。${g.solution}`);
    }
    return V('stopped', '停止中', 'gray', '「開始」を押すと待機を始めます。');
  }

  switch (flow?.step) {
    case 'confirmed':
      return V('confirming', '商品確認', 'blue', '商品・価格・数量を確認しています。');
    case 'carted':
      return V('cart', 'カート', 'blue', 'カートの中身を確認しています。');
    case 'checkout':
      return V('checkout', 'チェックアウト', 'blue', 'チェックアウトの画面です。');
    case 'queued':
      return V('queue', '順番待ち', 'orange', '順番待ちです。画面を閉じずにお待ちください(順番待ちは回避しません)。');
    case 'handoff':
      return V('user_action', 'ユーザー操作待ち', 'orange', 'ご自身の操作が必要です。');
    default:
      break;
  }

  if (run.status === 'needs_check')
    return V('user_action', 'ユーザー操作待ち', 'orange', 'ページの在庫表示を読み取れません。目で確認してください。');
  if (run.status === 'in_stock')
    return V('in_stock', '在庫あり', 'green', '在庫ありの表示です。ご自身で商品を確認して購入してください。');
  if (run.status === 'out_of_stock') return V('out_of_stock', '在庫なし', 'blue', '在庫が出るのを待っています。');

  // 販売開始時刻になった直後(次回の予約に切り替わった後も、しばらくは「販売開始」と表示する)
  if (run.mode === 'live' && run.lastSaleAt !== null && now - run.lastSaleAt < 30 * 60_000)
    return V('sale_started', '販売開始', 'green', '販売開始の時刻になりました。商品ページを確認してください。');
  if (run.mode === 'live' && run.nextSaleAt !== null && now < run.nextSaleAt)
    return V('waiting', '待機中', 'blue', '販売開始時刻まで待っています。画面を開いたままにしてください。');
  return V('sale_started', '販売開始', 'green', '販売開始の時刻になりました。商品ページを確認してください。');
}
