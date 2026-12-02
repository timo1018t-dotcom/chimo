import type { Env } from '../background/service';

const OFFSCREEN_URL = 'offscreen.html';

async function ensureOffscreen(): Promise<void> {
  const has = await chrome.offscreen.hasDocument?.().catch(() => false);
  if (has) return;
  try {
    await chrome.offscreen.createDocument({
      url: OFFSCREEN_URL,
      reasons: [chrome.offscreen.Reason.AUDIO_PLAYBACK],
      justification: '販売開始・在庫確認の通知音を再生するため',
    });
  } catch (e) {
    // 同時に複数回呼ばれた場合の "Only a single offscreen document" は無視してよい
    if (!(e instanceof Error) || !/single offscreen/i.test(e.message)) throw e;
  }
}

/** 通知音。音声ファイルは同梱せず、オフスクリーン文書で WebAudio のビープ音を鳴らす。 */
export async function playSound(): Promise<void> {
  await ensureOffscreen();
  await chrome.runtime.sendMessage({ t: 'offscreen:beep' });
}

export function createChromeEnv(version: string): Env {
  return {
    now: () => Date.now(),
    uuid: () => crypto.randomUUID(),
    version,
    extensionOrigin: new URL(chrome.runtime.getURL('/')).origin,
    async notify(id, title, message, sticky) {
      await new Promise<void>((resolve) => {
        chrome.notifications.create(
          id,
          {
            type: 'basic',
            iconUrl: chrome.runtime.getURL('icons/icon128.png'),
            title,
            message,
            requireInteraction: sticky,
            silent: true, // 音は playSound() で鳴らし、ON/OFF を設定で制御する
          },
          () => {
            void chrome.runtime.lastError; // 失敗しても処理は止めない
            resolve();
          },
        );
      });
    },
    playSound,
    async setAlarm(name, whenMs) {
      await chrome.alarms.create(name, { when: whenMs });
    },
    async hasAlarm(name) {
      return (await chrome.alarms.get(name)) !== undefined;
    },
    async clearAlarms() {
      await chrome.alarms.clearAll();
    },
    async openTab(url) {
      await chrome.tabs.create({ url });
    },
  };
}
