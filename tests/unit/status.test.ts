import { describe, expect, it } from 'vitest';
import { IDLE_RUN } from '../../src/core/defaults';
import { newFlow } from '../../src/core/flow';
import { statusView } from '../../src/core/status';
import type { FlowState, Product, RunState } from '../../src/types';

const product: Product = { id: 'p', name: 'n', url: 'https://x.test/p', quantity: 1, maxPrice: null, enabled: true };
const run = (o: Partial<RunState> = {}): RunState => ({ ...IDLE_RUN, running: true, status: 'waiting', ...o });
const flow = (o: Partial<FlowState> = {}): FlowState => ({ ...newFlow('r'), ...o });

describe('statusView', () => {
  it('未設定', () => expect(statusView(IDLE_RUN, null, null, 0)).toMatchObject({ key: 'unset', tone: 'gray', label: '未設定' }));
  it('停止中', () => expect(statusView({ ...IDLE_RUN, status: 'stopped' }, null, product, 0)).toMatchObject({ key: 'stopped', tone: 'gray', label: '停止中' }));
  it('待機中(販売開始前)', () =>
    expect(statusView(run({ nextSaleAt: 1000 }), flow(), product, 500)).toMatchObject({ key: 'waiting', tone: 'blue', label: '待機中' }));
  it('販売開始(時刻到達後)', () =>
    expect(statusView(run({ nextSaleAt: 1000 }), flow(), product, 1500)).toMatchObject({ key: 'sale_started', tone: 'green' }));
  it('販売開始: 次回へ予約が切り替わった後も30分は「販売開始」と表示する', () => {
    const r = run({ nextSaleAt: 10_000_000, lastSaleAt: 1000 });
    expect(statusView(r, flow(), product, 5000)).toMatchObject({ key: 'sale_started', tone: 'green' });
    expect(statusView(r, flow(), product, 1000 + 31 * 60_000)).toMatchObject({ key: 'waiting' });
  });
  it('在庫なし / 在庫あり', () => {
    expect(statusView(run({ status: 'out_of_stock' }), flow(), product, 0)).toMatchObject({ key: 'out_of_stock', label: '在庫なし' });
    expect(statusView(run({ status: 'in_stock' }), flow(), product, 0)).toMatchObject({ key: 'in_stock', label: '在庫あり', tone: 'green' });
  });
  it('購入フローの各段階', () => {
    const k = (step: FlowState['step']) => statusView(run({ status: 'in_stock' }), flow({ step }), product, 0);
    expect(k('confirmed')).toMatchObject({ key: 'confirming', label: '商品確認' });
    expect(k('carted')).toMatchObject({ key: 'cart', label: 'カート' });
    expect(k('checkout')).toMatchObject({ key: 'checkout', label: 'チェックアウト' });
    expect(k('queued')).toMatchObject({ key: 'queue', label: '順番待ち', tone: 'orange' });
    expect(k('handoff')).toMatchObject({ key: 'user_action', tone: 'orange' });
  });
  it('確認が必要=ユーザー操作待ち(オレンジ)', () =>
    expect(statusView(run({ status: 'needs_check' }), flow(), product, 0)).toMatchObject({ key: 'user_action', tone: 'orange' }));
  it('完了(支払い画面へ到達・実行は終了)', () =>
    expect(statusView({ ...IDLE_RUN, running: false }, flow({ step: 'done' }), product, 0)).toMatchObject({ key: 'done', tone: 'green', label: '完了' }));
  it('エラー(赤)は理由と解決方法つき', () => {
    const v = statusView({ ...IDLE_RUN, running: false, lastError: 'price_exceeded' }, flow({ step: 'stopped' }), product, 0);
    expect(v).toMatchObject({ key: 'error', tone: 'red', label: 'エラー' });
    expect(v.detail).toContain('価格');
  });
  it('手動停止はエラーではなく停止中', () =>
    expect(statusView({ ...IDLE_RUN, running: false, lastError: 'manual_stop' }, flow({ step: 'stopped' }), product, 0)).toMatchObject({ key: 'stopped' }));
  it('すべての状態に文字ラベルがある(色だけに頼らない)', () => {
    const views = [
      statusView(IDLE_RUN, null, null, 0),
      statusView(run(), flow(), product, 0),
      statusView(run({ status: 'in_stock' }), flow({ step: 'queued' }), product, 0),
    ];
    for (const v of views) expect(v.label.length).toBeGreaterThan(0);
  });
});
