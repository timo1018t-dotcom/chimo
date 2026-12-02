import { chromeArea, Store } from '../storage/store';
import { createChromeEnv } from '../notifications/chromeEnv';
import { ALARM_LEAD, ALARM_SALE, Service } from './service';
import type { Request } from '../types/messages';

/**
 * Service Worker。状態は変数に持たず、すべて chrome.storage.local に保存する
 * (SW は30秒程度の無操作で停止するため)。
 */
const store = new Store(chromeArea);
const service = new Service(store, createChromeEnv(chrome.runtime.getManifest().version));

chrome.runtime.onInstalled.addListener(() => {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  void service.restore();
});
chrome.runtime.onStartup.addListener(() => void service.restore());
// SW が起動するたびに(スリープ復帰・再起動後を含む)状態を確認する
void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => undefined);
void service.restore();

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_LEAD || alarm.name === ALARM_SALE)
    void service.onAlarm(alarm.name, alarm.scheduledTime);
});

chrome.notifications.onClicked.addListener((id) => {
  void service.onNotificationClick(id);
  chrome.notifications.clear(id);
});

chrome.runtime.onMessage.addListener((msg: Request | { t: 'offscreen:beep' }, sender, sendResponse) => {
  if (msg.t === 'offscreen:beep') return false; // オフスクリーン文書宛て
  // 他の拡張機能からのメッセージは受け付けない
  if (sender.id !== chrome.runtime.id) return false;
  service.handle(msg).then(sendResponse, (e: unknown) =>
    sendResponse({ ok: false, message: e instanceof Error ? e.message : String(e) }),
  );
  return true; // 非同期で応答する
});
