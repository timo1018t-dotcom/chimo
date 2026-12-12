import { LicenseClient } from '../../license/client/client';
import { createKeyStore } from '../../license/client/keystore';
import { createTransport } from '../../license/client/transport';
import { Feedback } from '../notifications/feedback';
import { createKv, type KvEnv } from '../storage/kv';
import { mountApp } from '../ui/app';

/** ビルド時に scripts/build-mobile.mjs が注入する(対象外ドメインでは何もしない)。 */
declare const __ALLOWED_HOSTS__: string[];
declare const __VERSION__: string;
/** ビルドごとの識別子(日時)。画面・ログ・診断情報に出して、どのファイルで起きたことかを特定する。 */
declare const __BUILD_ID__: string;
/** 検証用ビルド(--dev)のときだけ true。販売用ビルドでは false で、下のテスト用の口は含まれない。 */
declare const __DEV__: boolean;
/** ライセンス認証を有効にするか。販売用ビルドでは必ず true。 */
declare const __LICENSE_ENFORCE__: boolean;
/** 認証サーバーの URL */
declare const __LICENSE_API__: string;
/** サーバー署名の公開鍵(JWK の JSON 文字列)。秘密鍵・管理者キーは含めない。 */
declare const __LICENSE_PUBKEY__: string;
declare const __PRODUCT_ID__: string;
declare const __SUPPORT__: string;
/** 実機検証版だけ、この時刻(epoch ms)を過ぎると何も表示しない。0 なら無期限(販売用ビルド)。 */
declare const __VERIFY_EXPIRES__: number;

// GM API は @grant で宣言したときだけ存在する。無い環境でも落ちないよう typeof で検出する。
declare const GM:
  | {
      getValue?: (k: string, d?: unknown) => Promise<unknown>;
      setValue?: (k: string, v: unknown) => Promise<void>;
      deleteValue?: (k: string) => Promise<void>;
      xmlHttpRequest?: (o: Record<string, unknown>) => unknown;
    }
  | undefined;
declare const GM_getValue: ((k: string, d?: unknown) => unknown) | undefined;
declare const GM_setValue: ((k: string, v: unknown) => void) | undefined;
declare const GM_deleteValue: ((k: string) => void) | undefined;
declare const GM_xmlhttpRequest: ((o: Record<string, unknown>) => unknown) | undefined;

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

function buildLicense(kv: ReturnType<typeof createKv>): LicenseClient | null {
  if (!__LICENSE_ENFORCE__) return null;
  let api = __LICENSE_API__;
  let pubkey = __LICENSE_PUBKEY__;
  if (__DEV__) {
    // 検証用ビルドだけ、テスト用の接続先・公開鍵に差し替えられる(販売用ビルドにはこの分岐は含まれない)
    const o = (window as unknown as { __SA_LICENSE__?: { api?: string; pubkey?: string } }).__SA_LICENSE__;
    if (o?.api) api = o.api;
    if (o?.pubkey) pubkey = o.pubkey;
  }
  const xhr = (() => {
    try {
      return typeof GM !== 'undefined' && GM && typeof GM.xmlHttpRequest === 'function' ? GM.xmlHttpRequest.bind(GM) : undefined;
    } catch {
      return undefined;
    }
  })();
  const legacy = typeof GM_xmlhttpRequest === 'function' ? GM_xmlhttpRequest : undefined;
  return new LicenseClient({
    kv,
    keyStore: createKeyStore(kv),
    transport: createTransport({ ...(xhr ? { gmXhr: xhr } : {}), ...(legacy ? { gmXhrLegacy: legacy } : {}) }),
    apiBase: api,
    productId: __PRODUCT_ID__,
    serverPublicJwk: JSON.parse(pubkey) as JsonWebKey,
  });
}

async function main(): Promise<void> {
  if (!__ALLOWED_HOSTS__.includes(location.hostname)) return; // 対象外ドメインでは実行しない
  if (__VERIFY_EXPIRES__ > 0 && Date.now() > __VERIFY_EXPIRES__) return; // 実機検証版は期限が来たら停止する
  if (window.top !== window) return; // iframe 内では表示しない
  if (document.getElementById('stock-assist-host')) return; // 二重表示の防止
  const kv = createKv(detectEnv());
  const handle = await mountApp({
    doc: document,
    win: window,
    kv,
    feedback: new Feedback(window),
    version: __VERSION__,
    build: __BUILD_ID__,
    license: buildLicense(kv),
    supportContact: __SUPPORT__,
  });
  if (__DEV__) (window as unknown as { __stockAssist?: unknown }).__stockAssist = handle;
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => void main());
else void main();
