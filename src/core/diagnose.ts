import type { ErrorCode, FlowState, LogEntry, Product, RunState, Settings } from '../types';
import { ERROR_GUIDE } from './errors';
import { validateProduct } from './validation';
import { findAdapter } from '../adapters';
import { nextSaleTime, toJst } from './scheduler';

export type CheckLevel = 'ok' | 'warn' | 'ng';
export interface Check {
  id: string;
  level: CheckLevel;
  label: string;
  detail: string;
}

export interface PreflightInput {
  now: number;
  settings: Settings;
  product: Product | null;
  run: RunState | null;
  flow: FlowState | null;
}

/**
 * 販売前の診断(通信はしない。保存してある設定と、いまの実行状態だけを見る)。
 * 時刻・商品・数量・価格上限・カート(動作の状態)・自動購入を、1つずつ「OK / 注意 / 要修正」で返す。
 */
export function preflight(i: PreflightInput): Check[] {
  const out: Check[] = [];
  const add = (id: string, level: CheckLevel, label: string, detail: string) => out.push({ id, level, label, detail });
  const { settings: s, product: p } = i;

  // 時刻
  const next = nextSaleTime(i.now, s.saleTime, s.days);
  if (next === null) add('time', 'ng', '販売開始の時刻', '時刻または曜日が未設定です(設定画面で入れてください)');
  else add('time', 'ok', '販売開始の時刻', `次の販売開始は ${toJst(next).date} ${toJst(next).time.slice(0, 5)}(日本時間。曜日・時刻とも設定済み)`);

  // 商品
  if (!p) {
    add('product', 'ng', '商品', '商品が未設定です');
    return out;
  }
  const v = validateProduct(p, [], 'https://demo.stock-assist.invalid');
  if (!v.ok) add('product', 'ng', '商品', Object.values(v.errors).join(' / '));
  else {
    const n = p.items?.length ?? 1;
    const adapter = findAdapter(p.url);
    add('product', 'ok', '商品', `${n}件の商品が設定済み${adapter ? '' : '(このお店は自動対応していません。カウントダウンのみ)'}`);
  }

  // 数量(各行)
  const items = p.items && p.items.length >= 2 ? p.items : [{ quantity: p.quantity }];
  const badQty = items.map((it, k) => ({ k, q: it.quantity })).filter((x) => !Number.isInteger(x.q) || x.q < 1 || x.q > 99);
  if (badQty.length > 0) add('quantity', 'ng', '数量', `${badQty.map((x) => x.k + 1).join('・')}つ目の数量が 1〜99 ではありません`);
  else add('quantity', 'ok', '数量', `合計 ${items.reduce((a, it) => a + it.quantity, 0)} 点`);

  // 初回商品の範囲
  if (p.firstScope === 'all') {
    add(
      'firstScope',
      'warn',
      '初回商品の範囲',
      '「一覧の全商品」です。希望の商品が買えないとき、希望外の商品(一覧で買える最初の1種類)を1個だけ、仮にチェックアウトへ進める可能性があります。順番待ちの間に希望品が買える状態になれば、その仮の1個だけ外します。そうならないまま決済の画面になった場合は、成功とは扱わず、手動の確認で止まります(順番の保持は保証されません)',
    );
  } else add('firstScope', 'ok', '初回商品の範囲', '「希望商品のみ」です(希望外の商品は買いません)');

  // 価格上限
  if (p.maxPrice === null) add('price', 'warn', '価格の上限', '上限なし(高い価格でも、設定どおり進みます)');
  else add('price', 'ok', '価格の上限', `1点あたり ${p.maxPrice.toLocaleString('ja-JP')} 円まで`);

  // 自動購入
  if (!s.autoPurchase) add('auto', 'warn', '自動購入', 'オフです(通知・カウントダウンのみ。カートには自分で入れます)');
  else add('auto', 'ok', '自動購入', 'オン(チェックアウト画面まで。支払いの確定は行いません)');

  // 実行状態・カート
  if (i.run?.blockedUntil && i.run.blockedUntil > i.now) add('blocked', 'ng', 'お店のアクセス制限', '制限がかかっています。解除の時刻まで開始できません(回避はしません)');
  if (i.run && !i.run.running) add('run', 'warn', '待機', '待機が開始されていません(「開始」を押してください)');
  else if (i.run?.running) add('run', 'ok', '待機', '待機中です');
  if (i.flow?.cartAttempted) add('cart', 'warn', 'カートの状態', 'カートに入れる操作を、すでに実行済みです(前回の続きの可能性があります。カートの中身を確認してください)');
  else add('cart', 'ok', 'カートの状態', 'カート操作は、まだ実行していません');
  return out;
}

export interface Failure {
  /** 分類。'unknown' は、根拠が足りず判断できない */
  category: ErrorCode | 'offline' | 'late' | 'license' | 'internal_error' | 'unknown';
  label: string;
  /** 根拠にしたログ(日時 / 出来事 / エラー)。無ければ空 */
  evidence: string[];
  /** 根拠が1つでもあれば true。false のときは「不明」として扱う */
  certain: boolean;
  solution: string;
}

const CODES = Object.keys(ERROR_GUIDE) as ErrorCode[];

/** ログと実行状態から、失敗の原因を分類する。根拠が無ければ「不明」と、はっきり返す(推測で埋めない) */
export function classifyFailure(logs: readonly LogEntry[], run: RunState | null, flow: FlowState | null): Failure {
  const fmt = (l: LogEntry) => `${l.date.slice(5)} ${l.time.slice(0, 8)} ${l.event}${l.error ? ` / ${l.error}` : ''}`;
  const recent = [...logs].reverse();
  const code: ErrorCode | null = flow?.stopCode ?? run?.lastError ?? null;
  const errLog = recent.find((l) => l.state === 'error' && l.error);
  const fromLog = errLog ? CODES.find((c) => errLog.error!.startsWith(`${c}:`)) : undefined;
  const picked = (fromLog ?? code ?? null);
  if (picked) {
    const g = ERROR_GUIDE[picked];
    return { category: picked, label: g.title, evidence: errLog && fromLog ? [fmt(errLog)] : [`実行状態の停止コード: ${picked}`], certain: true, solution: g.solution };
  }
  if (errLog) return { category: 'internal_error', label: '想定していないエラー', evidence: [fmt(errLog)], certain: true, solution: '診断情報をコピーして、販売者に送ってください。' };
  const lic = recent.find((l) => l.state === 'license_error');
  if (lic) return { category: 'license', label: 'ライセンスの問題', evidence: [fmt(lic)], certain: true, solution: '設定画面のライセンスの状態を確認してください。' };
  const off = recent.find((l) => l.state === 'offline');
  if (off) return { category: 'offline', label: '通信が切れました', evidence: [fmt(off)], certain: true, solution: '電波・Wi-Fi を確認し、待機を開始し直してください。' };
  const late = recent.find((l) => l.state === 'late');
  if (late) return { category: 'late', label: '休止中に販売開始時刻を過ぎました', evidence: [fmt(late)], certain: true, solution: '画面を開いたまま待機してください(端末の自動ロックを長めに)。' };
  return { category: 'unknown', label: '原因は不明です', evidence: [], certain: false, solution: 'ログに失敗の記録がありません。診断情報をコピーして、販売者に送ってください。' };
}
