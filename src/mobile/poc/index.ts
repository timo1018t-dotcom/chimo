import { Feedback } from '../notifications/feedback';
import { createKv, type KvEnv } from '../storage/kv';
import { mountPoc } from './panel';

/** ビルド時に scripts/build-mobile.mjs が注入する(対象外ドメインでは何もしない)。 */
declare const __ALLOWED_HOSTS__: string[];
declare const __VERSION__: string;

// GM API は @grant で宣言したときだけ存在する。無い環境でも落ちないよう typeof で検出する。
declare const GM:
  | {
      getValue?: (k: string, d?: unknown) => Promise<unknown>;
      setValue?: (k: string, v: unknown) => Promise<void>;
      deleteValue?: (k: string) => Promise<void>;
    }
  | undefined;
declare const GM_getValue: ((k: string, d?: unknown) => unknown) | undefined;
declare const GM_setValue: ((k: string, v: unknown) => void) | undefined;
declare const GM_deleteValue: ((k: string) => void) | undefined;

function detectEnv(): KvEnv {
  const env: KvEnv = {};
  try {
    if (typeof GM !== 'undefined' && GM) env.gm = GM;
  } catch {
    /* 無視 */
  }
  try {
    if (typeof GM_getValue === 'function' && typeof GM_setValue === 'function') {
      env.gmGet = GM_getValue;
      env.gmSet = GM_setValue;
      if (typeof GM_deleteValue === 'function') env.gmDel = GM_deleteValue;
    }
  } catch {
    /* 無視 */
  }
  try {
    env.local = window.localStorage;
  } catch {
    /* 無視 */
  }
  return env;
}

async function main() {
  if (!__ALLOWED_HOSTS__.includes(location.hostname)) return; // 対象外ドメインでは実行しない
  if (window.top !== window) return; // iframe 内では表示しない
  if (document.getElementById('stock-assist-host')) return; // 二重表示の防止
  await mountPoc({
    doc: document,
    win: window,
    kv: createKv(detectEnv()),
    feedback: new Feedback(window),
    version: __VERSION__,
  });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => void main());
else void main();
