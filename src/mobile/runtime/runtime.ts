import { DEMO_HOST } from '../../adapters/mock';
import { Service, type Env } from '../../background/service';
import type { Bridge } from '../../content/controller';
import { Store } from '../../storage/store';
import type { CtxResponse, NotifyKind, Request } from '../../types/messages';
import type { Feedback } from '../notifications/feedback';
import { kvArea, type CachedArea } from '../storage/kvArea';
import type { Kv } from '../storage/kv';

/** 画面内に出す通知(iOS では端末通知が使えるとは限らないため、これが主役) */
export interface Notice {
  id: number;
  at: number;
  kind: NotifyKind;
  title: string;
  message: string;
  sticky: boolean;
}

export { DEMO_HOST };
export const DEMO_ORIGIN = `https://${DEMO_HOST}`;

export interface RuntimeDeps {
  kv: Kv;
  feedback: Feedback;
  version: string;
  now?: () => number;
  /** 通知が発生したとき(画面に表示する) */
  onNotice?: (n: Notice) => void;
  /** 音が鳴らせなかったとき */
  onSoundFailed?: () => void;
  /** 本番サイトの商品ページを開く(通常は同じタブで移動) */
  openLive?: (url: string) => void;
  /** デモ用の模擬ストアを開く */
  openDemo?: () => void;
  /** 無料版・有料版(ライセンスの状態から。無ければ有料版) */
  tier?: () => import('../../core/tier').Tier;
}

export interface Runtime {
  service: Service;
  store: Store;
  area: CachedArea;
  bridge: Bridge;
  notices: Notice[];
  /** 時間が来たアラームを処理する。ページのタイマーから 250ms ごとに呼ぶ。 */
  tick(): Promise<void>;
  call<T = unknown>(req: Request): Promise<{ ok: true; data: T } | { ok: false; errors?: Record<string, string>; message?: string }>;
}

/**
 * モバイル版の実行基盤。Chrome 拡張と同じ Service / Store / Controller をそのまま使い、
 * chrome.* に依存する部分(通知・アラーム・音・タブ)だけをここで差し替える。
 */
export function createRuntime(d: RuntimeDeps): Runtime {
  const now = d.now ?? (() => Date.now());
  const area = kvArea(d.kv);
  const store = new Store(area);
  const alarms = new Map<string, number>();
  const notices: Notice[] = [];
  let seq = 0;

  const env: Env = {
    now,
    uuid: () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `run-${now()}-${++seq}`),
    version: d.version,
    extensionOrigin: DEMO_ORIGIN,
    ...(d.tier ? { tier: d.tier } : {}),
    async notify(id, title, message, sticky) {
      const kind = (id.startsWith('open:') ? id.split(':')[1] : id.split(':')[0]) as NotifyKind;
      const n: Notice = { id: ++seq, at: now(), kind, title, message, sticky };
      notices.push(n);
      if (notices.length > 20) notices.shift();
      d.onNotice?.(n);
      d.feedback.notify(title, message); // 使えれば端末通知も(補助)
    },
    async playSound() {
      const ok = await d.feedback.beep();
      d.feedback.vibrate();
      if (!ok) d.onSoundFailed?.();
    },
    async setAlarm(name, when) {
      alarms.set(name, when);
    },
    async hasAlarm(name) {
      return alarms.has(name);
    },
    async clearAlarms() {
      alarms.clear();
    },
    async openTab(url) {
      if (new URL(url).hostname === DEMO_HOST) d.openDemo?.();
      else d.openLive?.(url);
    },
  };

  const service = new Service(store, env);

  const call: Runtime['call'] = async (req) => (await service.handle(req)) as never;
  const data = async <T,>(req: Request): Promise<T | null> => {
    const r = await service.handle(req);
    return r.ok ? (r.data as T) : null;
  };

  const bridge: Bridge = {
    ctx: async () => (await data<CtxResponse>({ t: 'ctx' })) as CtxResponse,
    flow: (patch, status, log) =>
      data({ t: 'flow', patch, ...(status ? { status } : {}), ...(log ? { log } : {}) }),
    notify: async (key, title, message, kind, markT5) =>
      (await data<boolean>({ t: 'notify', key, title, message, kind, ...(markT5 ? { markT5 } : {}) })) ?? false,
    halt: async (code, reason) => void (await data({ t: 'halt', code, reason })),
  };

  return {
    service,
    store,
    area,
    bridge,
    notices,
    call,
    async tick() {
      const t = now();
      for (const [name, when] of [...alarms]) {
        if (when <= t) {
          alarms.delete(name);
          await service.onAlarm(name, when);
        }
      }
    },
  };
}
