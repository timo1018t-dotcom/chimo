import { ALL_DAYS, formatCountdown, nextSaleTime, parseTime, toJst } from '../../core/scheduler';
import { Feedback } from '../notifications/feedback';
import type { Kv } from '../storage/kv';

/** STEP 1 PoC: パネル表示・開始/停止・カウントダウン・設定保存と復元・音声通知の検証用。 */
export interface PocState {
  saleTime: string;
  running: boolean;
  targetAt: number | null;
  /** すでに「販売開始」を通知した targetAt(再読み込みで二重通知しない) */
  firedFor: number | null;
  expanded: boolean;
  soundOn: boolean;
}

export const DEFAULT_POC: PocState = {
  saleTime: '12:00',
  running: false,
  targetAt: null,
  firedFor: null,
  expanded: true,
  soundOn: true,
};

type Tone = 'idle' | 'wait' | 'ok' | 'user' | 'error';
const TONE_LABEL: Record<Tone, string> = {
  idle: '停止中',
  wait: '待機中',
  ok: '販売開始',
  user: 'ユーザー操作待ち',
  error: 'エラー',
};

const CSS = `
:host { all: initial; }
* { box-sizing: border-box; font-family: -apple-system, "Hiragino Sans", "Yu Gothic UI", sans-serif; }
.wrap { position: fixed; left: 0; right: 0; bottom: 0; z-index: 2147483647; padding: 8px 8px calc(8px + env(safe-area-inset-bottom)); pointer-events: none; display: flex; justify-content: center; }
.card { pointer-events: auto; width: min(100%, 440px); background: #fff; color: #1f2937; border: 1px solid #e5e7eb; border-radius: 16px; box-shadow: 0 6px 24px rgba(0,0,0,.18); padding: 12px 14px; max-height: 70vh; overflow: auto; }
.pill { pointer-events: auto; margin-left: auto; min-height: 44px; padding: 0 18px; border: 0; border-radius: 999px; background: #7c3aed; color: #fff; font-size: 15px; font-weight: 700; box-shadow: 0 4px 14px rgba(124,58,237,.45); }
.head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.title { font-weight: 800; color: #7c3aed; font-size: 15px; }
.badge { display: inline-block; padding: 4px 10px; border-radius: 999px; font-weight: 700; font-size: 13px; }
.idle { background: #f3f4f6; color: #4b5563; } .wait { background: #dbeafe; color: #1d4ed8; } .ok { background: #dcfce7; color: #15803d; } .user { background: #ffedd5; color: #c2410c; } .error { background: #fee2e2; color: #b91c1c; }
.count { font-size: 34px; font-weight: 800; color: #7c3aed; font-variant-numeric: tabular-nums; margin: 6px 0 2px; }
.muted { font-size: 12px; color: #6b7280; line-height: 1.6; }
.row { display: flex; gap: 8px; margin: 8px 0; }
button.b { flex: 1; min-height: 48px; border: 0; border-radius: 12px; font-size: 16px; font-weight: 700; background: #7c3aed; color: #fff; }
button.b.stop { background: #b91c1c; } button.b.sub { background: #fff; color: #7c3aed; border: 2px solid #7c3aed; } button.b:disabled { background: #d1d5db; color: #fff; }
button.min { min-height: 44px; min-width: 44px; border: 0; background: none; font-size: 20px; color: #6b7280; }
label { font-size: 13px; font-weight: 700; display: block; margin-top: 6px; }
input[type=time] { width: 100%; min-height: 44px; font-size: 18px; border: 1px solid #d1d5db; border-radius: 10px; padding: 0 10px; }
.banner { margin: 8px 0; padding: 10px; border-radius: 10px; font-size: 14px; line-height: 1.5; background: #fef3c7; color: #92400e; }
.diag { font-size: 12px; color: #374151; line-height: 1.7; margin: 6px 0 0; padding-left: 16px; }
`;

export interface PocDeps {
  doc: Document;
  win: Window & typeof globalThis;
  kv: Kv;
  feedback: Feedback;
  now?: () => number;
  version: string;
}

export interface PocHandle {
  /** テスト用: 1回分の更新 */
  tick(): Promise<void>;
  host: HTMLElement;
  destroy(): void;
}

const STORE_KEY = 'poc-state';
const MISSED_GRACE_MS = 60_000;

export async function mountPoc(d: PocDeps): Promise<PocHandle> {
  const now = d.now ?? (() => Date.now());
  const { doc, kv, feedback } = d;
  let state: PocState = { ...DEFAULT_POC, ...(await kv.get<Partial<PocState>>(STORE_KEY, {})) };
  let banner = '';
  let bannerTone: 'warn' = 'warn';
  let hiddenAt: number | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;

  const save = async () => kv.set(STORE_KEY, state);

  const host = doc.createElement('div');
  host.id = 'stock-assist-host';
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `<style>${CSS}</style><div class="wrap"><div id="slot"></div></div>`;
  const slot = root.getElementById('slot') as HTMLElement;
  doc.documentElement.append(host);

  // 起動時の復元。時刻を過ぎていたら、何もせず警告だけ出す(意図しない再開をしない)。
  if (state.running && state.targetAt !== null && now() >= state.targetAt) {
    const late = now() - state.targetAt;
    if (late > MISSED_GRACE_MS && state.firedFor !== state.targetAt) {
      banner = `販売開始時刻を過ぎています(約${Math.round(late / 60000)}分前)。商品ページをご確認ください。`;
      state = { ...state, running: false };
      await save();
    }
  }

  function tone(): Tone {
    if (state.running) return now() >= (state.targetAt ?? Infinity) ? 'ok' : 'wait';
    if (state.firedFor !== null && state.firedFor === state.targetAt) return 'ok';
    return 'idle';
  }

  function render() {
    const t = tone();
    const clock = toJst(now()).time.slice(0, 8);
    const left = state.targetAt !== null && state.running ? formatCountdown(state.targetAt - now()) : '--:--:--';
    if (!state.expanded) {
      slot.innerHTML = `<div style="display:flex"><button class="pill" data-testid="expand" aria-label="Stock Assist を開く">Stock Assist</button></div>`;
      slot.querySelector('[data-testid=expand]')?.addEventListener('click', async () => {
        state = { ...state, expanded: true };
        await save();
        render();
      });
      return;
    }
    slot.innerHTML = `
      <div class="card" role="region" aria-label="Stock Assist">
        <div class="head"><span class="title">Stock Assist Mobile <span class="muted">PoC v${d.version}</span></span>
          <button class="min" data-testid="collapse" aria-label="折りたたむ">▾</button></div>
        <div><span class="badge ${t}" data-testid="status">${TONE_LABEL[t]}</span>
          <span class="muted" style="margin-left:8px">現在 <span data-testid="clock">${clock}</span> (日本時間)</span></div>
        <div class="count" data-testid="countdown" aria-live="off">${left}</div>
        <div class="muted" data-testid="target"></div>
        ${banner ? `<div class="banner" role="status" data-testid="banner"></div>` : ''}
        <label for="sa-time">販売開始時刻(日本時間)</label>
        <input id="sa-time" type="time" data-testid="time" value="${state.saleTime}" />
        <div class="row">
          <button class="b" data-testid="start" ${state.running ? 'disabled' : ''}>開始</button>
          <button class="b stop" data-testid="stop" ${state.running ? '' : 'disabled'}>停止</button>
        </div>
        <div class="row">
          <button class="b sub" data-testid="sound-test">通知音をテスト</button>
          <button class="b sub" data-testid="notif-test">端末通知を試す</button>
        </div>
        <label style="display:flex;align-items:center;gap:8px"><input type="checkbox" data-testid="sound-on" ${state.soundOn ? 'checked' : ''} style="width:22px;height:22px"> 通知音を鳴らす</label>
        <ul class="diag" data-testid="diag"></ul>
        <div class="muted">Safariを開いたまま、画面を点けておいてください。画面ロック・他アプリ中は動作を保証できません。</div>
      </div>`;
    if (banner) (slot.querySelector('[data-testid=banner]') as HTMLElement).textContent = banner;
    (slot.querySelector('[data-testid=target]') as HTMLElement).textContent =
      state.running && state.targetAt !== null ? `販売開始: ${toJst(state.targetAt).date} ${toJst(state.targetAt).time.slice(0, 5)}` : '';
    renderDiag();
    wire();
  }

  function renderDiag() {
    const ul = slot.querySelector('[data-testid=diag]');
    if (!ul) return;
    const g = feedback.diagnostics();
    const lines = [
      `保存方式: ${kv.kind}`,
      `通知音: ${g.audio}`,
      `画面スリープ防止: ${g.wakeLock}`,
      `端末通知: ${g.notification}`,
      `振動: ${g.vibrate}`,
      `表示状態: ${doc.visibilityState}`,
    ];
    ul.replaceChildren(
      ...lines.map((l) => {
        const li = doc.createElement('li');
        li.textContent = l;
        return li;
      }),
    );
  }

  function wire() {
    const q = (id: string) => slot.querySelector(`[data-testid=${id}]`) as HTMLElement;
    q('collapse').addEventListener('click', async () => {
      state = { ...state, expanded: false };
      await save();
      render();
    });
    (q('time') as HTMLInputElement).addEventListener('change', async (e) => {
      const v = (e.target as HTMLInputElement).value;
      if (!parseTime(v)) return;
      state = { ...state, saleTime: v };
      await save();
      banner = '';
    });
    q('start').addEventListener('click', onStart);
    q('stop').addEventListener('click', onStop);
    q('sound-test').addEventListener('click', onSoundTest);
    q('notif-test').addEventListener('click', onNotifTest);
    (q('sound-on') as HTMLInputElement).addEventListener('change', async (e) => {
      state = { ...state, soundOn: (e.target as HTMLInputElement).checked };
      await save();
    });
  }

  // 注意: 音の unlock はタップ内(同期的に開始される処理)で行う必要があるため、最初に await しない。
  async function onStart() {
    const unlocking = feedback.unlock();
    const timeInput = slot.querySelector('[data-testid=time]') as HTMLInputElement;
    const target = nextSaleTime(now(), timeInput.value, ALL_DAYS);
    if (target === null) {
      banner = '時刻の形式が正しくありません(例: 12:00)。';
      render();
      return;
    }
    const audio = await unlocking;
    void feedback.acquireWakeLock();
    state = { ...state, saleTime: timeInput.value, running: true, targetAt: target, firedFor: null };
    banner = audio === 'running' ? '' : '通知音を準備できませんでした。画面の表示でお知らせします。';
    await save();
    render();
  }

  async function onStop() {
    state = { ...state, running: false };
    banner = '';
    await feedback.releaseWakeLock();
    await save();
    render();
  }

  async function onSoundTest() {
    const audio = await feedback.unlock(); // タップ内で呼ばれるので unlock できる
    const ok = await feedback.beep();
    banner = ok ? '通知音を鳴らしました。聞こえない場合は、本体の消音スイッチと音量を確認してください。' : `通知音を鳴らせませんでした(状態: ${audio})。画面の表示でお知らせします。`;
    render();
  }

  async function onNotifTest() {
    const perm = await feedback.requestNotification();
    const ok = perm === 'granted' && feedback.notify('Stock Assist', 'テスト通知です');
    banner = ok ? '端末通知を送りました。' : `この環境では端末通知を使えません(状態: ${perm})。画面の表示と音でお知らせします。`;
    render();
  }

  async function fire() {
    if (state.targetAt === null || state.firedFor === state.targetAt) return;
    state = { ...state, running: false, firedFor: state.targetAt };
    await save();
    banner = '販売開始の時刻です。商品ページを確認してください。';
    const sounded = state.soundOn ? await feedback.beep() : false;
    feedback.vibrate();
    feedback.notify('Stock Assist', '販売開始の時刻です');
    if (state.soundOn && !sounded) banner += '(通知音は鳴らせませんでした)';
    await feedback.releaseWakeLock();
    render();
  }

  async function tick() {
    if (state.running && state.targetAt !== null && now() >= state.targetAt) {
      await fire();
      return;
    }
    // 画面の時計とカウントダウンだけ更新する(全体を作り直さない)
    const c = slot.querySelector('[data-testid=countdown]');
    const k = slot.querySelector('[data-testid=clock]');
    if (k) k.textContent = toJst(now()).time.slice(0, 8);
    if (c) c.textContent = state.running && state.targetAt !== null ? formatCountdown(state.targetAt - now()) : '--:--:--';
  }

  function onVisibility() {
    if (doc.visibilityState === 'hidden') {
      hiddenAt = now();
      return;
    }
    const away = hiddenAt === null ? 0 : now() - hiddenAt;
    hiddenAt = null;
    if (state.running) {
      void feedback.acquireWakeLock(); // 非表示になるとロックは解除されるので再取得
      if (away > 3000) {
        banner = `約${Math.round(away / 1000)}秒間、画面が見えない状態でした。その間は通知が遅れている可能性があります。`;
      }
    }
    void tick().then(render);
  }

  doc.addEventListener('visibilitychange', onVisibility);
  d.win.addEventListener('pageshow', onVisibility);
  timer = setInterval(() => void tick(), 250);
  render();
  if (state.running) void feedback.acquireWakeLock();

  return {
    tick: async () => {
      await tick();
    },
    host,
    destroy() {
      if (timer) clearInterval(timer);
      doc.removeEventListener('visibilitychange', onVisibility);
      d.win.removeEventListener('pageshow', onVisibility);
      host.remove();
    },
  };
}
