import { ERROR_GUIDE } from '../core/errors';
import { freeProduct, type Tier } from '../core/tier';
import { newFlow } from '../core/flow';
import { markNotified, shouldNotify } from '../core/dedupe';
import { toCSV, toJSON } from '../core/log';
import { jstClock, LATE_THRESHOLD_MS, lateness, leadTime, nextSaleTime, saleTimePassedToday } from '../core/scheduler';
import { parseImport, validateProduct, validateSettings } from '../core/validation';
import { findAdapter } from '../adapters';
import type { Store } from '../storage/store';
import type { ErrorCode, FlowState, LogEntry, MetricRecord, Product, RunState } from '../types';
import type { AppState, CtxResponse, NotifyKind, Request, Response } from '../types/messages';

/** アクセス制限(429 など)のあと、開始できない時間(v1.6.1。所有者の了承した案: 1分) */
export const BLOCK_COOLDOWN_MS = 60_000;

/** chrome.* への依存を外に出したもの。テストではモックに差し替える。 */
export interface Env {
  now(): number;
  uuid(): string;
  version: string;
  extensionOrigin: string;
  notify(id: string, title: string, message: string, sticky: boolean): Promise<void>;
  /** true なら、事前通知・在庫通知・販売開始の通知・音を一切出さない(モバイル版)。画面内の状態表示と停止処理は変えない。 */
  noAlerts?: boolean;
  playSound(): Promise<void>;
  setAlarm(name: string, whenMs: number): Promise<void>;
  hasAlarm(name: string): Promise<boolean>;
  clearAlarms(): Promise<void>;
  openTab(url: string): Promise<void>;
  /** 無料版・有料版(無ければ有料版=これまでどおり)。無料版のときは、実行する商品を無料版の設定に置き換える */
  tier?(): Tier;
}

export const ALARM_LEAD = 'sa-lead';
export const ALARM_SALE = 'sa-sale';
/** ページの読み込み中などで販売開始の時刻をまたいだとき、この時間内なら、販売開始として扱う(再読み込みの時間枠と同じ2分) */
export const SALE_CATCHUP_MS = 120_000;

const ok = <T,>(data: T): Response<T> => ({ ok: true, data });

export class Service {
  constructor(
    private store: Store,
    private env: Env,
  ) {}

  /** 実行対象の商品(デモ中はデモ用商品) */
  private async activeProduct(run: RunState): Promise<Product | null> {
    if (run.mode === 'demo') return this.store.getDemoProduct();
    const saved = await this.store.getProduct();
    // 無料版の制限は、画面だけでなく、実行する設定そのものに適用する(保存してある設定は書き換えない)
    return this.isFree() ? freeProduct(saved) : saved;
  }
  private isFree(): boolean {
    return this.env.tier?.() === 'free';
  }

  /**
   * 保存の順番待ち。保存は「読む → 直す → 書く」なので、2つの処理が同時に走ると、片方の書き込みが消える
   * (実機のログで、記録の行が抜けていた)。入口(handle / onAlarm / restore)を、1つずつ順番に処理する。
   * 中から入口を呼び直さないこと(順番待ちが解けなくなる)。
   */
  private queue: Promise<unknown> = Promise.resolve();
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  handle(req: Request): Promise<Response> {
    return this.serial(() => this.handleNow(req));
  }

  private async handleNow(req: Request): Promise<Response> {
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
    const activeProduct = run.mode === 'demo' && (run.running || flow) ? ((await this.store.getDemoProduct()) ?? product) : this.isFree() ? freeProduct(product) : product;
    return { settings, product, activeProduct, run, flow, version: this.env.version };
  }

  private async ctx(): Promise<CtxResponse> {
    const run = await this.store.getRun();
    const product = await this.activeProduct(run);
    const flow = await this.store.getFlow();
    const settings = await this.store.getSettings();
    return {
      active: run.running && !!product && product.enabled && !!flow,
      product,
      flow,
      run,
      autoPurchase: settings.autoPurchase === true,
    };
  }

  // --- 開始・停止 -----------------------------------------------------------
  private async start(mode: 'live' | 'demo', demoProduct?: Product): Promise<Response> {
    const now = this.env.now();
    // お店からアクセスを制限された直後は、開始しない(制限中にまた読みに行かない。v1.6.1)
    const blockedUntil = mode === 'live' ? ((await this.store.getRun()).blockedUntil ?? null) : null;
    if (blockedUntil !== null && now < blockedUntil)
      return { ok: false, message: `お店からアクセスを制限されたため、${jstClock(blockedUntil)}(あと${Math.ceil((blockedUntil - now) / 1000)}秒)までは開始できません。制限が解けるまで待ってください` };
    let product: Product | null;
    if (mode === 'demo') {
      if (!demoProduct) return { ok: false, message: 'デモ用の商品が指定されていません' };
      // デモは拡張機能内の模擬サイトだけを対象にする(実店舗には一切アクセスしない)
      if (findAdapter(demoProduct.url)?.id !== 'mock-store')
        return { ok: false, message: 'デモは模擬サイトでのみ動作します' };
      await this.store.setDemoProduct(demoProduct);
      product = demoProduct;
    } else if (this.isFree()) {
      // 無料版: 商品の登録は要らない(決まった商品の一覧から探す)
      product = freeProduct(await this.store.getProduct());
    } else {
      product = await this.store.getProduct();
      if (!product) return { ok: false, message: '先に「設定」タブで商品を登録してください' };
      if (!product.enabled) return { ok: false, message: '商品が無効になっています。設定で有効にしてください' };
      // トップページや一覧ページのURLでは、在庫を読み取れず、何も起きない。始める前にお知らせして、設定へ誘導する。
      const adapter = findAdapter(product.url);
      if (adapter && adapter.id !== 'mock-store' && !(product.titleKeyword ?? '').trim()) {
        try {
          if (adapter.productKey(new URL(product.url)) === null)
            return {
              ok: false,
              message:
                '登録されているURLは、商品のページではありません。商品のページを登録するか、お店のトップページを登録して「商品名のキーワード」を入れてから、もう一度「開始」を押してください',
            };
        } catch {
          /* 形式エラーは保存時に出る */
        }
      }
    }
    const settings = await this.store.getSettings();
    const nextSaleAt = mode === 'live' ? nextSaleTime(now, settings.saleTime, settings.days) : null;
    if (mode === 'live' && nextSaleAt === null)
      return { ok: false, message: '販売開始時刻と曜日を確認してください' };

    // 今日が販売日で、販売開始時刻をすでに過ぎているときは、「開始」を押した時点を販売開始として、すぐ動き出す
    // (テスト・遅れて開始したとき用)。次回の販売開始は、通常どおり次の予定日に入れる。
    const immediate = mode === 'live' && saleTimePassedToday(now, settings.saleTime, settings.days) !== null;

    await this.store.setFlow(newFlow(this.env.uuid()));
    await this.store.setRun({
      running: true,
      mode,
      status: 'waiting',
      startedAt: now,
      nextSaleAt,
      lastSaleAt: immediate ? now : null,
      lastError: null,
    });
    await this.store.addLog(
      {
        product: product.name,
        event:
          mode === 'demo'
            ? 'デモ開始'
            : immediate
              ? `待機開始(販売開始時刻を過ぎているため、すぐ開始・予定の販売開始 ${settings.saleTime}:00・このあとの「販売開始から」は、この開始からの時間)`
              : `待機開始(予定の販売開始 ${nextSaleAt !== null ? `${jstClock(nextSaleAt).slice(0, 5)}:00` : '-'})`,
        state: 'waiting',
      },
      now,
    );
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
      blockedUntil: code === 'access_restricted' ? now + BLOCK_COOLDOWN_MS : (run.blockedUntil ?? null),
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
    const { timestamps, releaseAttempt, ...rest } = req.patch;
    const next: FlowState = { ...flow, ...rest, timestamps: { ...flow.timestamps, ...(timestamps ?? {}) } };
    // 二重処理防止: cartAttempted は一度 true になったら戻さない。
    // 例外は releaseAttempt だけ: 高速モードが、カートの中身を読んで「入っていない」と確かめたとき(422 など)
    if (flow.cartAttempted) next.cartAttempted = true;
    if (releaseAttempt === true) next.cartAttempted = false;
    // 記録だけ(状態の変更なし)のときは、状態を書き直さない(書き込みの回数を減らす)
    const changed = Object.keys(rest).length > 0 || Object.keys(timestamps ?? {}).length > 0 || releaseAttempt === true;
    if (changed) await this.store.setFlow(next);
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
    const alertKind = kind === 'lead' || kind === 'stock' || kind === 'manual' || kind === 'sale';
    const allowed = this.env.noAlerts
      ? !alertKind
      : kind === 'lead' ? settings.notifyLead !== false : kind === 'stock' || kind === 'manual' ? settings.notifyStock !== false : true;
    const map = await this.store.getNotified();
    if (!allowed || !shouldNotify(map, key, now)) return false;
    await this.store.setNotified(markNotified(map, key, now));

    const run = await this.store.getRun();
    const sticky = kind !== 'lead';
    const id = kind === 'sale' || kind === 'lead' || kind === 'manual' || kind === 'stock' ? `open:${key}` : `n:${key}`;
    await this.env.notify(id, title, message, sticky);
    const doneAt = this.env.now(); // T5: 通知の表示を依頼し終えた時刻(音の再生は含めない)
    if (!this.env.noAlerts && settings.soundEnabled !== false) await this.env.playSound();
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
    const lead = !this.env.noAlerts && settings.notifyLead ? leadTime(target, settings.leadMinutes ?? 0, now) : null;
    if (lead !== null) await this.env.setAlarm(ALARM_LEAD, lead);
  }

  /** Chrome 起動・SW 再起動・スリープ復帰時・ページを開いたときの状態確認 */
  restore(): Promise<void> {
    return this.serial(() => this.restoreNow());
  }

  private async restoreNow(): Promise<void> {
    const now = this.env.now();
    const run = await this.store.getRun();
    if (!run.running || run.mode !== 'live') return;
    const product = await this.store.getProduct();
    if (run.nextSaleAt !== null && run.nextSaleAt <= now) {
      const late = lateness(run.nextSaleAt, now);
      if (late <= SALE_CATCHUP_MS && (run.lastSaleAt ?? 0) < run.nextSaleAt) {
        // ページの読み込み中(再読み込み・移動)に、販売開始の時刻をまたいだ。
        // 以前は「過ぎていた」とだけ記録して、販売開始として扱わず、何も動かなかった。本来の時刻を販売開始とする。
        await this.store.addLog({ product: product?.name ?? '-', event: `販売開始時刻(ページの読み込み中に過ぎたため、読み込み後に開始。${late}ms遅れ)`, state: 'waiting', durationMs: late }, now);
        await this.store.patchRun({ lastSaleAt: run.nextSaleAt });
        await this.schedule();
        return;
      }
      // 休止中に販売開始時刻を過ぎていた
      await this.store.addLog({ product: product?.name ?? '-', event: '休止中に販売開始時刻を過ぎました', state: 'late', durationMs: late }, now);
      if (late > LATE_THRESHOLD_MS)
        await this.notify(`missed:${run.nextSaleAt}`, '販売開始時刻を過ぎていました', 'PCのスリープやChromeの終了で通知できませんでした。商品ページをご確認ください。', 'sale', false);
      await this.schedule();
      return;
    }
    const hasSale = await this.env.hasAlarm(ALARM_SALE);
    if (!hasSale) await this.schedule();
  }

  onAlarm(name: string, scheduledAt: number | null): Promise<void> {
    return this.serial(() => this.onAlarmNow(name, scheduledAt));
  }

  private async onAlarmNow(name: string, scheduledAt: number | null): Promise<void> {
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
      await this.store.addLog({ product: product?.name ?? '-', event: `販売開始時刻(予定 ${jstClock(run.nextSaleAt)}・ツールが処理した時刻との差 ${late}ms)`, state: 'waiting', durationMs: late }, now);
      await this.store.patchRun({ nextSaleAt: null, lastSaleAt: now });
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
