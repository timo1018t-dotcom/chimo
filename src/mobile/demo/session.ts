import { MockStoreAdapter } from '../../adapters/mock';
import { Controller } from '../../content/controller';
import type { Product } from '../../types';
import type { Runtime } from '../runtime/runtime';
import { BASE_CFG, MockStoreEngine, productUrl, PRODUCT_TITLE, type MockCfg } from './mockStore';

export interface Scenario {
  id: string;
  label: string;
  description: string;
  cfg: Partial<MockCfg>;
  quantity: number;
  maxPrice: number | null;
  /** 期待される結果(テスト・説明用) */
  expect: 'handoff' | 'stop';
  expectError?: string;
}

export const SCENARIOS: Scenario[] = [
  { id: 'normal', label: '通常の購入フロー', description: '在庫が復活 → カート → チェックアウト → 順番待ち → 支払い画面まで進みます。', cfg: {}, quantity: 1, maxPrice: 5000, expect: 'handoff' },
  { id: 'queue', label: '長めの順番待ち', description: '順番待ちが長いとき、回避せずに待ちます。', cfg: { queueMs: 12000 }, quantity: 1, maxPrice: 5000, expect: 'handoff' },
  { id: 'price', label: '価格が上限を超えた', description: '価格が上限(5,000円)を超えているため、カートに入れず停止します。', cfg: { price: 9800 }, quantity: 1, maxPrice: 5000, expect: 'stop', expectError: 'price_exceeded' },
  { id: 'limit', label: '数量制限', description: '希望数量が購入上限を超えているため、停止します(制限は回避しません)。', cfg: { perOrderLimit: 1 }, quantity: 2, maxPrice: 5000, expect: 'stop', expectError: 'quantity_limit' },
  { id: 'neterror', label: '通信エラー', description: 'サーバーエラーが出たら、安全に停止します。', cfg: { serverError: true }, quantity: 1, maxPrice: 5000, expect: 'stop', expectError: 'server_error' },
  { id: 'auth', label: '本人確認(ログイン)が必要', description: 'ログイン画面が出たら停止します。入力はしません。', cfg: { authRequired: true }, quantity: 1, maxPrice: 5000, expect: 'stop', expectError: 'auth_required' },
  { id: 'captcha', label: 'CAPTCHA・アクセス制限', description: '人間確認の画面が出たら、回避せず停止します。', cfg: { accessRestricted: true }, quantity: 1, maxPrice: 5000, expect: 'stop', expectError: 'access_restricted' },
  { id: 'soldout', label: '売り切れ(販売終了)', description: '販売が終了していたら停止します。', cfg: { ended: true }, quantity: 1, maxPrice: 5000, expect: 'stop', expectError: 'sale_ended' },
  { id: 'structure', label: 'ページの構造が変わった', description: '在庫表示を読み取れないとき、勝手に進まず「ユーザー操作待ち」になります。', cfg: { structureChanged: true }, quantity: 1, maxPrice: 5000, expect: 'stop' },
];

export interface DemoSession {
  engine: MockStoreEngine;
  scenario: Scenario;
  /** デモを終了する(模擬ストアを閉じ、実行中なら停止) */
  end(): Promise<void>;
}

export interface DemoOptions {
  doc: Document;
  container: HTMLElement;
  rt: Runtime;
  scenario: Scenario;
  now?: () => number;
  /** ページの変化を待たずに高速に回すための上書き(計測用) */
  cfgOverride?: Partial<MockCfg>;
}

export async function startDemo(o: DemoOptions): Promise<DemoSession> {
  const { doc, container, rt, scenario } = o;
  const frame = doc.createElement('iframe');
  frame.setAttribute('title', '模擬のお店(操作リハーサル・本番ではありません)');
  frame.style.cssText = 'width:100%;height:100%;border:0;background:#fff';
  container.replaceChildren(frame);

  const cfg: MockCfg = { ...BASE_CFG, ...scenario.cfg, ...o.cfgOverride };
  let ctrl: Controller | null = null;
  const engine = new MockStoreEngine({
    doc,
    frame,
    cfg,
    ...(o.now ? { now: o.now } : {}),
    onPage: () => {
      ctrl?.stop();
      ctrl = new Controller({
        adapter: MockStoreAdapter,
        doc: engine.document,
        href: () => engine.currentUrl,
        bridge: rt.bridge,
        navigate: (url) => engine.go(url),
        pollMs: 0,
      });
      void ctrl.start();
    },
  });

  const product: Product = {
    id: 'demo',
    name: PRODUCT_TITLE,
    url: productUrl,
    quantity: scenario.quantity,
    maxPrice: scenario.maxPrice,
    enabled: true,
  };
  const r = await rt.call({ t: 'start', mode: 'demo', demoProduct: product });
  if (!r.ok) throw new Error(r.message ?? 'デモを開始できませんでした');
  engine.go(productUrl);

  return {
    engine,
    scenario,
    async end() {
      ctrl?.stop();
      engine.destroy();
      const run = await rt.store.getRun();
      if (run.running && run.mode === 'demo') await rt.call({ t: 'stop' });
      container.replaceChildren();
    },
  };
}
