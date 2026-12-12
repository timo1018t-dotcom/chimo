/**
 * 通知音・振動・端末通知・画面スリープ防止。
 * iOS Safari は音声再生にユーザー操作が必要なため、unlock() は必ず「ボタンのタップ内」で呼ぶ。
 * どれも「使えれば使う」補助。使えない場合に備え、画面内メッセージ(呼び出し側)が主役。
 */
export interface Diagnostics {
  audio: 'running' | 'suspended' | 'locked' | 'unsupported' | 'error';
  wakeLock: 'held' | 'unsupported' | 'denied' | 'idle';
  notification: 'granted' | 'denied' | 'default' | 'unsupported';
  vibrate: 'available' | 'unsupported';
}

type AudioCtor = typeof AudioContext;

export class Feedback {
  private ctx: AudioContext | null = null;
  private lock: { release(): Promise<void> } | null = null;
  private wl: Diagnostics['wakeLock'] = 'idle';
  private audio: Diagnostics['audio'] = 'locked';

  constructor(private win: Window & typeof globalThis = window as Window & typeof globalThis) {}

  /** ユーザー操作(タップ)の中で呼ぶ。AudioContext を作成して resume する。 */
  async unlock(): Promise<Diagnostics['audio']> {
    const Ctor: AudioCtor | undefined =
      this.win.AudioContext ?? (this.win as unknown as { webkitAudioContext?: AudioCtor }).webkitAudioContext;
    if (!Ctor) return (this.audio = 'unsupported');
    try {
      if (!this.ctx) this.ctx = new Ctor();
      if (this.ctx.state !== 'running') await this.ctx.resume();
      // 無音を一度鳴らして、再生許可を確実にする(iOS の慣習的な unlock)
      const buf = this.ctx.createBuffer(1, 1, 22050);
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.connect(this.ctx.destination);
      src.start(0);
      this.audio = this.ctx.state === 'running' ? 'running' : 'suspended';
    } catch {
      this.audio = 'error';
    }
    return this.audio;
  }

  /** 通知音(3音)。鳴らせなかったら false を返し、呼び出し側が画面表示で代替する。 */
  async beep(): Promise<boolean> {
    const ctx = this.ctx;
    if (!ctx) return false;
    try {
      if (ctx.state !== 'running') await ctx.resume();
      if (ctx.state !== 'running') return false;
      const t0 = ctx.currentTime;
      [880, 1175, 1568].forEach((f, i) => {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.type = 'sine';
        o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t0 + i * 0.2);
        g.gain.exponentialRampToValueAtTime(0.3, t0 + i * 0.2 + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + i * 0.2 + 0.18);
        o.connect(g).connect(ctx.destination);
        o.start(t0 + i * 0.2);
        o.stop(t0 + i * 0.2 + 0.19);
      });
      return true;
    } catch {
      return false;
    }
  }

  vibrate(pattern: number | number[] = [200, 100, 200]): boolean {
    try {
      return typeof this.win.navigator.vibrate === 'function' ? this.win.navigator.vibrate(pattern) : false;
    } catch {
      return false;
    }
  }

  /** 待機中に画面が暗くならないようにする(対応していれば)。非表示になると解除されるので再取得が必要。 */
  async acquireWakeLock(): Promise<Diagnostics['wakeLock']> {
    const wl = (this.win.navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock;
    if (!wl) return (this.wl = 'unsupported');
    try {
      this.lock = await wl.request('screen');
      return (this.wl = 'held');
    } catch {
      return (this.wl = 'denied');
    }
  }

  async releaseWakeLock(): Promise<void> {
    try {
      await this.lock?.release();
    } catch {
      /* 無視 */
    }
    this.lock = null;
    if (this.wl === 'held') this.wl = 'idle';
  }

  /** 端末の通知を試す(任意)。許可は「ボタンのタップ内」で要求する。 */
  async requestNotification(): Promise<Diagnostics['notification']> {
    const N = (this.win as unknown as { Notification?: typeof Notification }).Notification;
    if (!N) return 'unsupported';
    try {
      return (await N.requestPermission()) as Diagnostics['notification'];
    } catch {
      return 'unsupported';
    }
  }

  notify(title: string, body: string): boolean {
    const N = (this.win as unknown as { Notification?: typeof Notification }).Notification;
    if (!N || N.permission !== 'granted') return false;
    try {
      new N(title, { body });
      return true;
    } catch {
      return false;
    }
  }

  diagnostics(): Diagnostics {
    const N = (this.win as unknown as { Notification?: typeof Notification }).Notification;
    return {
      audio: this.audio,
      wakeLock: this.wl,
      notification: N ? (N.permission as Diagnostics['notification']) : 'unsupported',
      vibrate: typeof this.win.navigator.vibrate === 'function' ? 'available' : 'unsupported',
    };
  }
}
