import type { SiteAdapter } from '../adapters/types';
import { decide, DEFAULT_FLOW_TIMEOUT_MS, DEFAULT_QUEUE_TIMEOUT_MS } from '../core/flow';
import { ERROR_GUIDE } from '../core/errors';
import type { NewLog } from '../core/log';
import type {
  FlowState,
  PageSnapshot,
  StockStatus,
  Timestamps,
} from '../types';
import type { CtxResponse, FlowPatch, NotifyKind } from '../types/messages';

export interface Bridge {
  ctx(): Promise<CtxResponse>;
  flow(patch: FlowPatch, status?: StockStatus, log?: NewLog): Promise<FlowState | null>;
  notify(key: string, title: string, message: string, kind: NotifyKind, markT5?: boolean): Promise<boolean>;
  halt(code: import('../types').ErrorCode, reason: string): Promise<void>;
}

export interface ControllerDeps {
  adapter: SiteAdapter;
  doc: Document;
  href: () => string;
  bridge: Bridge;
  now?: () => number;
  navigate: (url: string) => void;
  flowTimeoutMs?: number;
  queueTimeoutMs?: number;
  /** DOM の変化がなくても定期的に確認する間隔(ms)。0 で無効 */
  pollMs?: number;
}

/**
 * ページ上での実行役。判断は core/flow.decide() に任せ、ここでは
 *  1) ページを読み取り(adapter.parse)
 *  2) 判断を仰ぎ
 *  3) 結果を実行(クリック・遷移・バックグラウンドへの報告)
 * だけを行う。ユーザー情報の入力・送信は一切行わない。
 */
export class Controller {
  private ctx: CtxResponse | null = null;
  private busy = false;
  private again = false;
  private ended = false;
  private observer: MutationObserver | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastStatus: StockStatus | null = null;
  private lastCtxAt = 0;
  private readonly now: () => number;

  constructor(private d: ControllerDeps) {
    this.now = d.now ?? (() => Date.now());
  }

  async start(): Promise<void> {
    const ctx = await this.d.bridge.ctx();
    this.ctx = ctx;
    this.lastCtxAt = this.now();
    if (!ctx.active || !ctx.product) return;
    // 登録された商品と同じサイトのページだけを対象にする
    try {
      if (new URL(ctx.product.url).host !== new URL(this.d.href()).host) return;
    } catch {
      return;
    }
    this.observer = new MutationObserver(() => this.kick());
    this.observer.observe(this.d.doc.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
    const poll = this.d.pollMs ?? 1000;
    if (poll > 0) this.timer = setInterval(() => this.kick(), poll);
    await this.evaluate();
  }

  stop(): void {
    this.ended = true;
    this.observer?.disconnect();
    if (this.timer) clearInterval(this.timer);
  }

  private kick(): void {
    if (this.ended) return;
    if (this.busy) {
      this.again = true;
      return;
    }
    void this.evaluate();
  }

  /** テスト用: 1回分の評価が終わるまで待つ */
  async evaluate(): Promise<void> {
    if (this.busy || this.ended) return;
    this.busy = true;
    try {
      do {
        this.again = false;
        await this.step();
      } while (this.again && !this.ended);
    } catch (e) {
      this.stop();
      await this.d.bridge.halt('internal', e instanceof Error ? e.message : String(e));
    } finally {
      this.busy = false;
    }
  }

  private async refreshCtx(force: boolean): Promise<boolean> {
    if (force || this.now() - this.lastCtxAt > 500) {
      this.ctx = await this.d.bridge.ctx();
      this.lastCtxAt = this.now();
    }
    if (!this.ctx || !this.ctx.active || !this.ctx.flow || !this.ctx.product) {
      this.stop(); // 停止された/完了した
      return false;
    }
    return true;
  }

  private async step(): Promise<void> {
    if (!(await this.refreshCtx(false))) return;
    const ctx = this.ctx as CtxResponse;
    let flow = ctx.flow as FlowState;
    const product = ctx.product as NonNullable<CtxResponse['product']>;
    const { adapter } = this.d;
    const url = new URL(this.d.href());
    const snap = adapter.parse(this.d.doc, url);
    const t = this.now();

    // --- 観測による時刻の記録(T3: カート反映, T4: チェックアウト到達) ---
    const stamps: Timestamps = {};
    let step = flow.step;
    if (flow.cartAttempted && flow.timestamps.T3 === undefined) {
      const carted =
        (snap.kind === 'product' && (snap.cartQuantity ?? 0) >= 1) ||
        (snap.kind === 'cart' && (snap.cartQuantity ?? 0) >= 1);
      if (carted) {
        stamps.T3 = t;
        step = 'carted';
      }
    }
    let reachedCheckout = false;
    if (snap.kind === 'checkout' && flow.timestamps.T4 === undefined) {
      stamps.T4 = t;
      if (flow.timestamps.T3 === undefined && stamps.T3 === undefined) stamps.T3 = t;
      step = 'checkout';
      reachedCheckout = true;
    }
    if (snap.kind === 'queue' && flow.step !== 'queued' && flow.cartAttempted) step = 'queued';
    if (Object.keys(stamps).length > 0 || step !== flow.step) {
      const next = await this.d.bridge.flow({ step, timestamps: stamps });
      if (next) flow = next;
      this.ctx = { ...ctx, flow };
    }
    if (reachedCheckout) {
      void this.d.bridge.notify(`checkout:${flow.runId}`, 'チェックアウト画面に到達しました', 'ご自身で内容を確認して、手続きを進めてください。', 'checkout', true);
    }

    const action = decide({
      snapshot: snap,
      flow,
      product,
      caps: adapter.capabilities,
      productKey: adapter.productKey(new URL(product.url)),
      now: t,
      flowTimeoutMs: this.d.flowTimeoutMs ?? DEFAULT_FLOW_TIMEOUT_MS,
      queueTimeoutMs: this.d.queueTimeoutMs ?? DEFAULT_QUEUE_TIMEOUT_MS,
    });

    switch (action.type) {
      case 'wait': {
        const status = action.status ?? statusFor(snap, flow);
        await this.setStatus(status);
        if (status === 'needs_check') {
          void this.d.bridge.notify(
            `needs:${flow.runId}`,
            '確認が必要です',
            'ページの在庫表示を読み取れませんでした。商品ページを目で確認してください。',
            'error',
            false,
          );
        }
        if (snap.kind === 'queue' && flow.step === 'queued' && step === 'queued') {
          void this.d.bridge.notify(`queue:${flow.runId}`, '順番待ちの画面です', 'サイトの案内に従ってお待ちください。順番待ちは回避しません。', 'queue', false);
        }
        return;
      }

      case 'confirm': {
        // 在庫を検知 → 価格・数量・商品の一致を decide() が確認済み → 商品確認完了
        const t1 = this.now();
        const stamps2: Timestamps = { T1: t1, T2: t1 };
        if (snap.restockedAt !== undefined) stamps2.T0 = snap.restockedAt;
        if (!(await this.refreshCtx(true))) return;
        const saved = await this.d.bridge.flow(
          { step: 'confirmed', detectedAt: t1, timestamps: stamps2 },
          'in_stock',
          { product: product.name, event: '在庫を検知', state: 'in_stock' },
        );
        if (!saved) return;
        this.ctx = { ...(this.ctx as CtxResponse), flow: saved };
        void this.d.bridge.notify(`stock:${flow.runId}`, '在庫ありを検知しました', `${product.name} の在庫が確認できました。`, 'stock', false);
        this.again = true;
        return;
      }

      case 'addToCart': {
        if (!(await this.refreshCtx(true))) return;
        // 二重処理防止: クリックする「前に」記録する。記録に失敗したらクリックしない。
        const saved = await this.d.bridge.flow({ cartAttempted: true }, 'in_stock', {
          product: product.name,
          event: 'カート追加を実行',
          state: 'in_stock',
        });
        if (!saved || !saved.cartAttempted) return;
        this.ctx = { ...(this.ctx as CtxResponse), flow: saved };
        if (!adapter.addToCart(this.d.doc, product.quantity)) {
          this.stop();
          await this.d.bridge.halt('structure_changed', 'カート追加ボタンが見つかりません');
        }
        return;
      }

      case 'gotoCheckout': {
        const target = adapter.checkoutUrl(url);
        if (!target) {
          this.stop();
          await this.d.bridge.halt('automation_disabled', 'チェックアウトへの自動移動は無効です');
          return;
        }
        if (flow.step === 'checkout') return; // 二重遷移防止
        if (!(await this.refreshCtx(true))) return;
        await this.d.bridge.flow({ step: 'checkout' });
        this.stop();
        this.d.navigate(target);
        return;
      }

      case 'notifyManual': {
        await this.setStatus('in_stock');
        void this.d.bridge.notify(
          `manual:${flow.runId}`,
          '在庫ありの表示を検知しました',
          `${product.name}: 開いているページで在庫ありの表示になりました。購入はご自身の操作で行ってください。`,
          'manual',
          false,
        );
        return;
      }

      case 'handoff': {
        this.stop();
        await this.d.bridge.notify(`payment:${flow.runId}`, '支払い画面です。ご自身で決済してください', '内容を確認し、決済はご自身で行ってください。', 'payment', false);
        await this.d.bridge.flow({ step: 'done' }, 'in_stock', {
          product: product.name,
          event: '支払い画面へ引き渡し',
          state: 'handoff',
        });
        return;
      }

      case 'stop': {
        this.stop();
        await this.d.bridge.halt(action.code, action.reason);
        return;
      }
    }
  }

  private async setStatus(status: StockStatus): Promise<void> {
    if (this.lastStatus === status || this.ctx?.run.status === status) {
      this.lastStatus = status;
      return;
    }
    this.lastStatus = status;
    await this.d.bridge.flow({}, status);
    if (this.ctx) this.ctx = { ...this.ctx, run: { ...this.ctx.run, status } };
  }
}

function statusFor(snap: PageSnapshot, flow: FlowState): StockStatus {
  if (snap.kind === 'product') {
    if (snap.stock === 'out') return 'out_of_stock';
    if (snap.stock === 'ended') return 'ended';
    if (snap.stock === 'in') return 'in_stock';
    return 'needs_check';
  }
  if (flow.cartAttempted) return 'in_stock';
  return 'waiting';
}

export { ERROR_GUIDE };
