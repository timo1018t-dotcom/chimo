import { ERROR_GUIDE } from '../core/errors';
import { newFlow } from '../core/flow';
import { markNotified, shouldNotify } from '../core/dedupe';
import { toCSV, toJSON } from '../core/log';
import { LATE_THRESHOLD_MS, lateness, leadTime, nextSaleTime } from '../core/scheduler';
import { parseImport, validateProduct, validateSettings } from '../core/validation';
import { findAdapter } from '../adapters';
import type { Store } from '../storage/store';
import type { ErrorCode, FlowState, LogEntry, MetricRecord, Product, RunState } from '../types';
import type { AppState, CtxResponse, NotifyKind, Request, Response } from '../types/messages';

/** chrome.* への依存を外に出したもの。テストではモックに差し替える。 */
export interface Env {
  now(): number;
  uuid(): string;
  version: string;
  extensionOrigin: string;
  notify(id: string, title: string, message: string, sticky: boolean): Promise<void>;
  playSound(): Promise<void>;
  setAlarm(name: string, whenMs: number): Promise<void>;
  hasAlarm(name: string): Promise<boolean>;
  clearAlarms(): Promise<void>;
  openTab(url: string): Promise<void>;
}

export const ALARM_LEAD = 'sa-lead';
export const ALARM_SALE = 'sa-sale';

const ok = <T,>(data: T): Response<T> => ({ ok: true, data });

export class Service {
  constructor(
    private store: Store,
    private env: Env,
  ) {}

  /** 実行対象の商品(デモ中はデモ用商品) */
  private async activeProduct(run: RunState): Promise<Product | null> {
    return run.mode === 'demo' ? this.store.getDemoProduct() : this.store.getProduct();
  }

  async handle(req: Request): Promise<Response> {
    try {
      switch (req.t) {
        case 'state':
          return ok(await this.state());
        case 'saveSettings': {
          const v = validateSettings(req.settings);
          if (!v.ok) return { ok: false, errors: v.errors };
          await this.store.setSettings(req.settings);
          const run = await this.store.getRun();
          if (run.running && run.mode === 'live') await this.schedule(); // 設定変更を反映
          return ok(null);
        }
        case 'saveProduct': {
          if (req.product === null) {
            await this.store.setProduct(null);
            if ((await this.store.getRun()).mode === 'live') await this.stop('manual_stop', '商品が削除されました');
            return ok(null);
          }
          const v = validateProduct(req.product, [], this.env.extensionOrigin);
          if (!v.ok) return { ok: false, errors: v.errors };
          await this.store.setProduct(req.product);
          return ok(null);
        }
        case 'start':
          return await this.start(req.mode, req.demoProduct);
        case 'stop':
          await this.stop('manual_stop', 'ユーザーが停止しました');
          return ok(null);
        case 'openProduct': {
          const run = await this.store.getRun();
          const p = await this.activeProduct(run);
          const product = p ?? (await this.store.getProduct());
          if (!product) return { ok: false, message: '商品が登録されていません' };
          await this.env.openTab(product.url);
          return ok(null);
        }
        case 'testSound':
          await this.env.playSound();
          return ok(null);
        case 'clearLogs':
          await this.store.clearLogs();
          return ok(null);
        case 'resetAll':
          await this.env.clearAlarms();
          await this.store.resetAll();
          return ok(null);
        case 'exportSettings': {
          const [settings, product] = await Promise.all([this.store.getSettings(), this.store.getProduct()]);
          return ok(JSON.stringify({ app: 'stock-assist', version: this.env.version, settings, product }, null, 2));
        }
        case 'importSettings': {
          const parsed = parseImport(req.json);
          if (!parsed) return { ok: false, message: '設定ファイルの形式が正しくありません' };
          if (parsed.product) {
            const v = validateProduct(parsed.product, [], this.env.extensionOrigin);
            if (!v.ok) return { ok: false, errors: v.errors, message: '設定ファイル内の商品情報が正しくありません' };
          }
          await this.store.setSettings(parsed.settings);
          await this.store.setProduct(parsed.product);
          return ok(null);
        }
        case 'ctx':
          return ok(await this.ctx());
        case 'flow':
          return await this.patchFlow(req);
        case 'notify':
          return ok(await this.notify(req.key, req.title, req.message, req.kind, req.markT5 ?? false));
        case 'halt':
          await this.stop(req.code, req.reason);
          return ok(null);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      await this.store.addLog({ product: '-', event: '内部エラー', state: 'error', error: msg }, this.env.now());
      return { ok: false, message: msg };
    }
  }

  async state(): Promise<AppState> {
    const [settings, product, run, flow] = await Promise.all([
      this.store.getSettings(),
      this.store.getProduct(),
      this.store.getRun(),
      this.store.getFlow(),
    ]);
    return { settings, product, run, flow, version: this.env.version };
  }

  private async ctx(): Promise<CtxResponse> {
    const run = await this.store.getRun();
    const product = await this.activeProduct(run);
    const flow = await this.store.getFlow();
    return { active: run.running && !!product && product.enabled && !!flow, product, flow, run };
  }

  // --- 開始・停止 -----------------------------------------------------------
  private async start(mode: 'live' | 'demo', demoProduct?: Product): Promise<Response> {
    const now = this.env.now();
    let product: Product | null;
    if (mode === 'demo') {
      if (!demoProduct) return { ok: false, message: 'デモ用の商品が指定されていません' };
      // デモは拡張機能内の模擬サイトだけを対象にする(実店舗には一切アクセスしない)
      if (findAdapter(demoProduct.url)?.id !== 'mock-store')
        return { ok: false, message: 'デモは模擬サイトでのみ動作します' };
      await this.store.setDemoProduct(demoProduct);
      product = demoProduct;
    } else {
      product = await this.store.getProduct();
      if (!product) return { ok: false, message: '先に「設定」タブで商品を登録してください' };
      if (!product.enabled) return { ok: false, message: '商品が無効になっています。設定で有効にしてください' };
    }
    const settings = await this.store.getSettings();
    const nextSaleAt = mode === 'live' ? nextSaleTime(now, settings.saleTime, settings.days) : null;
    if (mode === 'live' && nextSaleAt === null)
      return { ok: false, message: '販売開始時刻と曜日を確認してください' };

    await this.store.setFlow(newFlow(this.env.uuid()));
    await this.store.setRun({
      running: true,
      mode,
      status: 'waiting',
      startedAt: now,
      nextSaleAt,
      lastError: null,
    });
    await this.store.addLog({ product: product.name, event: mode === 'demo' ? 'デモ開始' : '待機開始', state: 'waiting' }, now);
    if (mode === 'live') await this.schedule();
    return ok(null);
  }

  async stop(code: ErrorCode, reason: string): Promise<void> {
    const now = this.env.now();
    const run = await this.store.getRun();
    const product = await this.activeProduct(run);
    const flow = await this.store.getFlow();
    await this.env.clearAlarms();
    const manual = code === 'manual_stop';
    await this.store.setRun({
      ...run,
      running: false,
      status: manual ? 'stopped' : code === 'sale_ended' ? 'ended' : 'error',
      nextSaleAt: null,
      lastError: manual ? null : code,
    });
    if (flow && flow.step !== 'done') {
      const stopped: FlowState = { ...flow, step: 'stopped', stopCode: code };
      await this.store.setFlow(stopped);
      if (run.mode === 'demo' && flow.detectedAt !== null)
        await this.recordMetric({ runId: flow.runId, ok: false, timestamps: flow.timestamps, stopCode: code });
    }
    await this.store.addLog(
      { product: product?.name ?? '-', event: manual ? '停止' : '自動停止', state: manual ? 'stopped' : 'error', error: manual ? undefined : `${code}: ${reason}` },
      now,
    );
    if (!manual) {
      const guide = ERROR_GUIDE[code];
      await this.notify(`error:${flow?.runId ?? 'x'}:${code}`, `停止しました: ${guide.title}`, guide.solution, 'error', false);
    }
  }

  private async recordMetric(m: MetricRecord) {
    await this.store.addMetric(m);
  }

  // --- コンテンツスクリプトからの更新 --------------------------------------------------
  private async patchFlow(req: Extract<Request, { t: 'flow' }>): Promise<Response> {
    const flow = await this.store.getFlow();
    if (!flow) return { ok: false, message: 'no flow' };
    if (flow.step === 'stopped' || flow.step === 'done') return ok(flow); // 停止後は更新を受け付けない
    const { timestamps, ...rest } = req.patch;
    const next: FlowState = { ...flow, ...rest, timestamps: { ...flow.timestamps, ...(timestamps ?? {}) } };
    // 二重処理防止: cartAttempted は一度 true になったら戻さない
    if (flow.cartAttempted) next.cartAttempted = true;
    await this.store.setFlow(next);
    if (req.status) await this.store.patchRun({ status: req.status });
    if (req.log) await this.store.addLog(req.log, this.env.now());
    if (next.step === 'done') {
      // 支払い画面へ引き渡し完了。以降はユーザーが決済する。
      await this.env.clearAlarms();
      await this.store.patchRun({ running: false, nextSaleAt: null });
    }
    return ok(next);
  }

  // --- 通知 ----------------------------------------------------------------------
  /** 同一イベントの通知は重複させない。戻り値: 実際に通知したか */
  async notify(key: string, title: string, message: string, kind: NotifyKind, markT5: boolean): Promise<boolean> {
    const now = this.env.now();
    const settings = await this.store.getSettings();
    const allowed =
      kind === 'lead' ? settings.notifyLead : kind === 'stock' || kind === 'manual' ? settings.notifyStock : true;
    const map = await this.store.getNotified();
    if (!allowed || !shouldNotify(map, key, now)) return false;
    await this.store.setNotified(markNotified(map, key, now));

    const run = await this.store.getRun();
    const sticky = kind !== 'lead';
    const id = kind === 'sale' || kind === 'lead' || kind === 'manual' || kind === 'stock' ? `open:${key}` : `n:${key}`;
    await this.env.notify(id, title, message, sticky);
    const doneAt = this.env.now(); // T5: 通知の表示を依頼し終えた時刻(音の再生は含めない)
    if (settings.soundEnabled) await this.env.playSound();
    await this.store.addLog({ product: (await this.activeProduct(run))?.name ?? '-', event: `通知: ${title}`, state: kind, durationMs: doneAt - now }, doneAt);

    if (markT5) {
      const flow = await this.store.getFlow();
      if (flow && flow.timestamps.T5 === undefined && flow.step !== 'stopped') {
        const timestamps = { ...flow.timestamps, T5: doneAt };
        await this.store.setFlow({ ...flow, timestamps });
        if (run.mode === 'demo' && timestamps.T4 !== undefined)
          await this.recordMetric({ runId: flow.runId, ok: true, timestamps });
      }
    }
    return true;
  }

  // --- アラーム ------------------------------------------------------------------
  /** 次回の販売開始と事前通知のアラームを(再)作成する。SW 起動のたびに呼べるよう冪等にしてある。 */
  async schedule(): Promise<void> {
    const now = this.env.now();
    const run = await this.store.getRun();
    if (!run.running || run.mode !== 'live') return;
    const settings = await this.store.getSettings();
    const saleAt = run.nextSaleAt && run.nextSaleAt > now ? run.nextSaleAt : nextSaleTime(now, settings.saleTime, settings.days);
    // 設定が変わっている可能性があるので、常に設定から再計算した値を採用する
    const fresh = nextSaleTime(now, settings.saleTime, settings.days);
    const target = fresh ?? saleAt;
    await this.env.clearAlarms();
    if (target === null) {
      await this.store.patchRun({ nextSaleAt: null });
      return;
    }
    await this.store.patchRun({ nextSaleAt: target });
    await this.env.setAlarm(ALARM_SALE, target);
    const lead = settings.notifyLead ? leadTime(target, settings.leadMinutes, now) : null;
    if (lead !== null) await this.env.setAlarm(ALARM_LEAD, lead);
  }

  /** Chrome 起動・SW 再起動・スリープ復帰時の状態確認 */
  async restore(): Promise<void> {
    const now = this.env.now();
    const run = await this.store.getRun();
    if (!run.running || run.mode !== 'live') return;
    const product = await this.store.getProduct();
    if (run.nextSaleAt !== null && run.nextSaleAt <= now) {
      // 休止中に販売開始時刻を過ぎていた
      const late = lateness(run.nextSaleAt, now);
      await this.store.addLog({ product: product?.name ?? '-', event: '休止中に販売開始時刻を過ぎました', state: 'late', durationMs: late }, now);
      if (late > LATE_THRESHOLD_MS)
        await this.notify(`missed:${run.nextSaleAt}`, '販売開始時刻を過ぎていました', 'PCのスリープやChromeの終了で通知できませんでした。商品ページをご確認ください。', 'sale', false);
      await this.schedule();
      return;
    }
    const hasSale = await this.env.hasAlarm(ALARM_SALE);
    if (!hasSale) await this.schedule();
  }

  async onAlarm(name: string, scheduledAt: number | null): Promise<void> {
    const now = this.env.now();
    const run = await this.store.getRun();
    if (!run.running) return;
    const product = await this.store.getProduct();
    const late = scheduledAt === null ? 0 : lateness(scheduledAt, now);
    const lateNote = late > LATE_THRESHOLD_MS ? '(PCの休止などで遅れて通知しています)' : '';
    if (name === ALARM_LEAD && run.nextSaleAt) {
      const mins = Math.max(0, Math.round((run.nextSaleAt - now) / 60000));
      await this.notify(`lead:${run.nextSaleAt}`, `まもなく販売開始(約${mins}分後)`, `${product?.name ?? '商品'}の販売開始が近づいています。${lateNote}`, 'lead', false);
    } else if (name === ALARM_SALE && run.nextSaleAt) {
      await this.notify(`sale:${run.nextSaleAt}`, '販売開始の時刻です', `クリックして商品ページを開きます。${lateNote}`, 'sale', false);
      await this.store.addLog({ product: product?.name ?? '-', event: '販売開始時刻', state: 'waiting', durationMs: late }, now);
      await this.store.patchRun({ nextSaleAt: null });
      await this.schedule(); // 次回分
    }
  }

  async onNotificationClick(id: string): Promise<void> {
    if (!id.startsWith('open:')) return;
    const run = await this.store.getRun();
    const product = (await this.activeProduct(run)) ?? (await this.store.getProduct());
    if (product) await this.env.openTab(product.url);
  }

  exportLogs(format: 'csv' | 'json', logs: LogEntry[]): string {
    return format === 'csv' ? toCSV(logs) : toJSON(logs);
  }
}
