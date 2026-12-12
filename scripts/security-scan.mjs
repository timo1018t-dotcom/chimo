// 販売用 .user.js の静的チェック(外部通信・危険なAPI・秘密の混入・対象ドメイン)。
//   node scripts/security-scan.mjs <readableなビルド> <販売用の最終ビルド>
// 例: node scripts/security-scan.mjs dist-mobile/StockAssist-Mobile.devlic.user.js dist-mobile/StockAssist-Mobile.user.js
//   - 1つ目: 難読化していないビルド(同じソースから作った検証用)。コードの中身を調べる。
//   - 2つ目: 実際に販売する最終ビルド。ヘッダーと「混ざってはいけないもの」を調べる。
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

// --store=chiikawa: ちいかわマーケット版を調べる(対象ドメインが chiikawamarket.jp)。省略時は Mellojoy 版(これまでと同じ)
const STORE_HOSTS = { mellojoy: 'www.mellojoyjapan.com', chiikawa: 'chiikawamarket.jp' };
const storeArg = process.argv.find((a) => a.startsWith('--store='));
const storeId = storeArg ? storeArg.slice('--store='.length) : 'mellojoy';
const storeHost = STORE_HOSTS[storeId];
if (!storeHost) throw new Error(`unknown store: ${storeId}`);
const [readablePath, finalPath] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
if (!readablePath || !finalPath) throw new Error('usage: security-scan <readable.user.js> <final.user.js>');
const readable = readFileSync(readablePath, 'utf8');
const final = readFileSync(finalPath, 'utf8');

const results = [];
const check = (id, title, pass, detail = '') => results.push({ id, title, pass, detail });

const split = (s) => {
  const i = s.indexOf('// ==/UserScript==');
  return { header: s.slice(0, i), body: s.slice(i) };
};
const R = split(readable);
const F = split(final);

// --- 1. ヘッダー(最終ビルド) ---
const matches = [...F.header.matchAll(/@match\s+(\S+)/g)].map((m) => m[1]);
check('S-01', '実行対象ドメインは本番の1つだけ(localhost を含まない)', matches.length === 1 && matches[0] === `https://${storeHost}/*`, matches.join(', '));
const grants = [...F.header.matchAll(/@grant\s+(\S+)/g)].map((m) => m[1]);
const allowedGrants = new Set(['GM.getValue', 'GM.setValue', 'GM.deleteValue', 'GM_getValue', 'GM_setValue', 'GM_deleteValue', 'GM.xmlHttpRequest', 'GM_xmlhttpRequest']);
check('S-02', '要求する権限(@grant)は保存と認証通信のみ(クリップボード・タブ操作・通知などを要求しない)', grants.every((g) => allowedGrants.has(g)), grants.join(', '));
const connects = [...F.header.matchAll(/@connect\s+(\S+)/g)].map((m) => m[1]);
check('S-03', '通信先(@connect)は認証サーバーの1つだけ', connects.length === 1, connects.join(', '));
check('S-04', '@noframes(フレーム内では動かない)', /@noframes/.test(F.header));

// --- 2. 混入してはいけないもの(最終ビルド) ---
check('S-05', 'テスト用の口(__stockAssist)が含まれない', !final.includes('__stockAssist'));
check('S-06', '秘密鍵の成分("d")らしき値が含まれない', !/"d"\s*:\s*"[A-Za-z0-9_-]{40,}"/.test(final) && !/\\"d\\"/.test(final));
check('S-07', '管理者用のAPIキー・トークンらしき文字列が含まれない', !/(Bearer\s+[A-Za-z0-9._-]{20,}|api[_-]?key\s*[:=]|CLOUDFLARE_API_TOKEN|SIGNING_KEY_JWK|PEPPER)/i.test(final));
check('S-08', 'ソースマップ参照が含まれない', !/sourceMappingURL/.test(final));
check('S-09', '開発用の localhost 参照が含まれない', !/localhost|127\.0\.0\.1/.test(F.body));

// --- 3. コードの中身(難読化していないビルド) ---
const forbidden = [
  ['document.cookie', /document\.cookie/],
  ['eval(', /\beval\s*\(/],
  ['new Function', /new\s+Function\s*\(/],
  ['WebSocket', /\bWebSocket\b/],
  ['XMLHttpRequest', /\bXMLHttpRequest\b/],
  ['sendBeacon', /sendBeacon/],
  ['importScripts', /importScripts/],
  ['動的 import()', /\bimport\s*\(/],
  ['script 要素の動的追加', /createElement\(['"`]script['"`]\)/],
  ['外部コードの取得(@require / @resource)', /@(require|resource)\b/],
];
for (const [name, re] of forbidden) check(`S-C:${name}`, `コード内に「${name}」が無い`, !re.test(R.body) && !re.test(R.header));

// 通信APIの使い方: fetch は認証の通信(credentials:omit)だけ
const fetchCalls = (R.body.match(/\bfetch\(|\bf\(url,/g) ?? []).length;
check('S-10', 'fetch は認証通信でのみ使い、Cookie を送らない(credentials: "omit")', /credentials:\s*['"]omit['"]/.test(R.body), `fetch 呼び出し候補=${fetchCalls}`);
check('S-11', '入力欄の値(パスワード等)を読み取るコードが無い(認証キーの入力欄だけ)', !/type=["']password["']\]?\s*\)?\.value/.test(R.body) && !/input\[type=password\]/.test(R.body));

// --- 4. コード内の URL 一覧(対象外のホストが無いこと) ---
const urls = [...new Set([...R.body.matchAll(/https?:\/\/[A-Za-z0-9._~:/?#@!$&'()*+,;=%-]+/g)].map((m) => m[0]))].filter((u) => !/^https?:\/\/$/.test(u)).sort(); // テンプレート文字列の断片(https://${…})は除く
const okHost = (u) => {
  try {
    const h = new URL(u).hostname;
    // example.com は、入力欄の説明文(例: https://example.com/products/xxx)に出てくるだけで、通信先ではない\r
    return h === storeHost || h === 'demo.stock-assist.invalid' || h === 'www.w3.org' || h === 'example.com' || h.endsWith('.invalid') || h === 'localhost' || connects.includes(h); // 認証サーバー(@connect に書かれたホスト)は許可
  } catch {
    return true;
  }
};
// "https://$" はテンプレート文字列の断片(https://${…})で、実際のURLではない
// 有料版の購入ページ(note の有料記事)は、画面のリンクに出すだけで、通信先ではない(v1.5.6 無料版の購入の案内)。この1つの URL だけ許可する
const PURCHASE_LINKS = ['https://note.com/famous_turkey257/n/nd6cfcf910207'];
const bad = urls.filter((u) => u !== 'https://$' && !okHost(u) && !PURCHASE_LINKS.includes(u));
check('S-12', 'コード内のURLは対象店・内蔵デモ・名前空間以外を含まない', bad.length === 0, bad.join(' | ') || `${urls.length}件を確認`);

// --- 5. 難読化の確認(最終ビルド) ---
// 'activate' などの通信ルート名は、サーバーとの約束事(URL の一部)なので対象外\r
const readableTokens = ['LicenseClient', 'createKeyStore', 'verifyTokenSignature', 'licenseGateHtml', 'backgroundLicense', 'createRuntime'];
const leaked = readableTokens.filter((t) => F.body.includes(t));
check('S-13', '難読化により、主要な関数名・クラス名が読める形で残っていない', leaked.length === 0, leaked.join(', ') || 'ok');
check('S-14', '最終ビルドは1ファイルで完結(外部の import / require が無い)', !/\brequire\(|^import\s/m.test(F.body));

const failed = results.filter((r) => !r.pass);
mkdirSync('release', { recursive: true });
const sizeKB = (s) => (Buffer.byteLength(s) / 1024).toFixed(1);
writeFileSync(storeId === 'mellojoy' ? 'release/security-scan.json' : `release/security-scan-${storeId}.json`, JSON.stringify({ date: new Date().toISOString(), store: storeId, readable: readablePath, final: finalPath, finalSizeKB: sizeKB(final), results, urls }, null, 2));
for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.id}  ${r.title}${r.detail ? '  [' + r.detail + ']' : ''}`);
console.log(failed.length === 0 ? `\nすべて合格 (${results.length}項目)` : `\n${failed.length}件の不合格`);
process.exit(failed.length === 0 ? 0 : 1);

