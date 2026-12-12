import { createKeyStore } from '../../license/client/keystore';
import { createTransport, type TransportEnv } from '../../license/client/transport';
import { createKv, type KvEnv } from '../storage/kv';

/**
 * ライセンス認証の実機検証用スクリプト(販売物ではない)。
 * iPhone の Safari + Userscripts で、次が使えるかを画面に表示する。
 *   1. GM ストレージの保存(再読み込み後も残るか)
 *   2. Web Crypto(ECDSA P-256 の非抽出鍵の生成・署名)
 *   3. IndexedDB への鍵の保存と、再読み込み後の読み出し・署名
 *   4. 外部の認証サーバーへの通信(GM.xmlHttpRequest / fetch、CORS)
 * 結果を「コピー」して、そのまま貼り付けて共有できる。個人情報・秘密は表示も送信もしない。
 */
declare const __ALLOWED_HOSTS__: string[];
/** 検証用ビルドに埋め込む認証サーバーの URL(任意。空なら入力欄は空) */
declare const __LICENSE_API__: string;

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
declare const GM_xmlhttpRequest: ((o: Record<string, unknown>) => unknown) | undefined;

interface Row {
  name: string;
  status: 'ok' | 'ng' | 'skip' | 'info';
  detail: string;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function kvEnv(): KvEnv {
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

function transportEnv(): TransportEnv {
  const env: TransportEnv = {};
  try {
    if (typeof GM !== 'undefined' && GM && typeof GM.xmlHttpRequest === 'function') env.gmXhr = GM.xmlHttpRequest.bind(GM);
  } catch {
    /* 無視 */
  }
  if (typeof GM_xmlhttpRequest === 'function') env.gmXhrLegacy = GM_xmlhttpRequest;
  return env;
}

async function run(apiBase: string): Promise<Row[]> {
  const rows: Row[] = [];
  const add = (name: string, status: Row['status'], detail: string) => rows.push({ name, status, detail });
  const kv = createKv(kvEnv());
  add('環境', 'info', `UA=${navigator.userAgent.replace(/\s+/g, ' ').slice(0, 120)}`);
  add('GM API', 'info', `GM=${typeof GM !== 'undefined' ? 'あり' : 'なし'} / GM.xmlHttpRequest=${typeof GM !== 'undefined' && GM && typeof GM.xmlHttpRequest === 'function' ? 'あり' : 'なし'} / GM_xmlhttpRequest=${typeof GM_xmlhttpRequest === 'function' ? 'あり' : 'なし'}`);

  // 1. GM ストレージ
  try {
    const prev = await kv.get<{ n: number; at: number } | null>('lcheck', null);
    const n = (prev?.n ?? 0) + 1;
    await kv.set('lcheck', { n, at: Date.now() });
    const back = await kv.get<{ n: number } | null>('lcheck', null);
    add('保存(GM ストレージ)', back?.n === n ? 'ok' : 'ng', `方式=${kv.kind} / 実行回数=${n}(2回目以降に前回の値が残っていれば、再読み込み後も保存されています。前回=${prev ? prev.n : 'なし'})`);
  } catch (e) {
    add('保存(GM ストレージ)', 'ng', String(e));
  }

  // 2. Web Crypto
  let signOk = false;
  try {
    const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify'])) as CryptoKeyPair;
    const data = new TextEncoder().encode('check');
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, data);
    const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pair.publicKey, sig, data);
    let exportBlocked = false;
    try {
      await crypto.subtle.exportKey('jwk', pair.privateKey);
    } catch {
      exportBlocked = true;
    }
    signOk = ok;
    add('暗号(非抽出鍵の生成・署名)', ok && exportBlocked ? 'ok' : 'ng', `署名の検証=${ok} / 秘密鍵の取り出しを拒否=${exportBlocked} / extractable=${pair.privateKey.extractable}`);
  } catch (e) {
    add('暗号(非抽出鍵の生成・署名)', 'ng', String(e));
  }

  // 3. IndexedDB に鍵を保存し、読み出して署名できるか(2回目以降の実行で「再読み込み後も残るか」が分かる)
  try {
    const ks = createKeyStore(kv);
    const existing = await ks.load();
    if (existing) {
      const sig = await existing.sign(new TextEncoder().encode('again'));
      add('鍵の保管(再読み込み後)', sig.length > 0 ? 'ok' : 'ng', `前回保存した鍵を読み出して署名できました / 保管方式=${existing.kind}`);
    } else {
      const created = await ks.create();
      add('鍵の保管(初回)', 'ok', `鍵を作成して保存しました / 保管方式=${created.kind}(indexeddb-nonextractable なら理想。もう一度実行して「再読み込み後」が ok になるか確認してください)`);
    }
  } catch (e) {
    add('鍵の保管', 'ng', String(e));
  }
  void signOk;

  // 4. 通信
  if (!apiBase) {
    add('通信(認証サーバー)', 'skip', '接続先URLが未入力です(サーバーを設置した後に確認します)');
  } else {
    const t = createTransport(transportEnv());
    try {
      const r = await t.post(`${apiBase.replace(/\/+$/, '')}/api/v1/license/challenge`, { installationId: '0'.repeat(32), productId: 'stock-assist-mobile' }, 10000);
      add('通信(認証サーバー)', r.status === 200 && r.body['ok'] === true ? 'ok' : 'ng', `方式=${t.kind} / HTTP ${r.status} / 応答=${JSON.stringify(r.body).slice(0, 80)}`);
    } catch (e) {
      add('通信(認証サーバー)', 'ng', `方式=${t.kind} / ${String(e)}(CORS・通信状態・URLを確認)`);
    }
    if (t.kind !== 'fetch') {
      const f = createTransport({ fetch: window.fetch.bind(window) });
      try {
        const r = await f.post(`${apiBase.replace(/\/+$/, '')}/api/v1/license/challenge`, { installationId: '0'.repeat(32), productId: 'stock-assist-mobile' }, 10000);
        add('通信(fetch でも試す)', r.status === 200 ? 'ok' : 'ng', `HTTP ${r.status}`);
      } catch (e) {
        add('通信(fetch でも試す)', 'ng', String(e));
      }
    }
  }
  return rows;
}

function mount(): void {
  const host = document.createElement('div');
  host.id = 'stock-assist-licensecheck';
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `<style>
    *{box-sizing:border-box;font-family:-apple-system,"Hiragino Sans",sans-serif}
    .wrap{position:fixed;left:0;right:0;bottom:0;z-index:2147483647;padding:8px 8px calc(8px + env(safe-area-inset-bottom))}
    .card{background:#fff;color:#1f2937;border:1px solid #e5e7eb;border-radius:16px;box-shadow:0 6px 24px rgba(0,0,0,.2);padding:12px 14px;max-height:75vh;overflow:auto;max-width:460px;margin:0 auto}
    h1{font-size:15px;margin:0 0 6px;color:#7c3aed}
    button{min-height:48px;border:0;border-radius:12px;background:#7c3aed;color:#fff;font-size:16px;font-weight:700;width:100%;margin:6px 0}
    button.sub{background:#fff;color:#7c3aed;border:2px solid #7c3aed}
    input{width:100%;min-height:46px;font-size:16px;border:1px solid #d1d5db;border-radius:10px;padding:0 10px}
    .row{font-size:12.5px;line-height:1.6;border-bottom:1px solid #e5e7eb;padding:6px 0;word-break:break-all}
    .ok{color:#15803d;font-weight:800}.ng{color:#b91c1c;font-weight:800}.skip,.info{color:#6b7280;font-weight:800}
    .note{font-size:12px;color:#6b7280;line-height:1.6}
  </style><div class="wrap"><div class="card">
    <h1>ライセンス認証 実機検証</h1>
    <p class="note">この画面は検証用です。結果を「コピー」して、そのまま送ってください。個人情報・秘密は表示も送信もしません。</p>
    <label class="note">認証サーバーのURL(未設置なら空欄のまま)</label>
    <input id="api" type="url" inputmode="url" autocomplete="off" placeholder="https://…workers.dev">
    <button id="go">検証を実行</button>
    <div id="out"></div>
    <button id="copy" class="sub" hidden>結果をコピー</button>
    <div class="note" id="msg"></div>
  </div></div>`;
  document.documentElement.append(host);
  const $ = <T extends HTMLElement>(id: string) => root.getElementById(id) as T;
  let text = '';
  try {
    $<HTMLInputElement>('api').value = localStorage.getItem('sa-lcheck-api') || __LICENSE_API__ || '';
  } catch {
    $<HTMLInputElement>('api').value = __LICENSE_API__ || '';
  }
  $('go').addEventListener('click', async () => {
    const api = $<HTMLInputElement>('api').value.trim();
    try {
      localStorage.setItem('sa-lcheck-api', api);
    } catch {
      /* 無視 */
    }
    $('go').textContent = '実行中…';
    const rows = await run(api);
    $('go').textContent = '検証を実行(もう一度)';
    $('out').innerHTML = rows.map((r) => `<div class="row"><span class="${r.status}">[${r.status === 'ok' ? 'OK' : r.status === 'ng' ? 'NG' : r.status === 'skip' ? '未実施' : '情報'}]</span> <b>${esc(r.name)}</b><br>${esc(r.detail)}</div>`).join('');
    text = rows.map((r) => `[${r.status.toUpperCase()}] ${r.name}: ${r.detail}`).join('\n');
    $('copy').hidden = false;
  });
  $('copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(text);
      $('msg').textContent = 'コピーしました。メモなどに貼り付けて共有してください。';
    } catch {
      $('msg').textContent = 'コピーできませんでした。上の結果をスクリーンショットで共有してください。';
    }
  });
}

if (__ALLOWED_HOSTS__.includes(location.hostname) && window.top === window && !document.getElementById('stock-assist-licensecheck')) {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
}
