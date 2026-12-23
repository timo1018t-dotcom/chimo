/**
 * 画面スリープ防止(Wake Lock)のみ。通知音・振動・端末通知は廃止した。
 * 待機中に画面が暗くならないようにする補助で、使えなくても動作は変わらない。
 */
export interface Diagnostics {
  wakeLock: 'held' | 'unsupported' | 'denied' | 'idle';
}

export class Feedback {
  private lock: { release(): Promise<void> } | null = null;
  private wl: Diagnostics['wakeLock'] = 'idle';

  constructor(private win: Window & typeof globalThis = window as Window & typeof globalThis) {}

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

  diagnostics(): Diagnostics {
    return { wakeLock: this.wl };
  }
}
