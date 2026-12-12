// モバイル版(.user.js)のビルド。単一ファイルに全てを含める(外部から何も読み込まない)。
//
//   node scripts/build-mobile.mjs release            販売用(ライセンス認証あり・難読化あり)。下の環境変数が必須
//   node scripts/build-mobile.mjs release --dev      検証用(ライセンス認証なし・localhost でも動作・難読化なし)
//   node scripts/build-mobile.mjs release --devlic   検証用(ライセンス認証あり。接続先・公開鍵はテストが実行時に差し込む)
//   node scripts/build-mobile.mjs poc                PoC 版
//
// 販売用ビルドの環境変数:
//   LICENSE_API_URL          認証サーバーの URL(https のみ)
//   LICENSE_PUBLIC_JWK_FILE  サーバー署名の公開鍵(scripts/license-keys.mjs が作る signing-public.jwk.json)
//   SUPPORT_CONTACT          お問い合わせ先の案内文(認証画面に表示)
//   PRODUCT_ID               製品ID(既定 stock-assist-mobile。--store=chiikawa のときは stock-assist-chiikawa)
//   DIST_ID                  配布ID(任意。再配布の追跡用の目印。個人情報は入れない)
//   --no-obfuscate           難読化しない(動作確認用)
//   --store=chiikawa         ちいかわマーケット版(別の配布物。release だけ)。省略時は Mellojoy 版(これまでと同じ)
import { build } from 'vite';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import JavaScriptObfuscator from 'javascript-obfuscator';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const target = process.argv[2] ?? 'poc';
const dev = process.argv.includes('--dev');
const devlic = process.argv.includes('--devlic');
const noObf = process.argv.includes('--no-obfuscate');
// --verify: 所有者が自分の iPhone で動作確認するための「実機検証版」(販売不可)。
//   ライセンス認証なし・本番ドメインのみ・テスト用の口なし・14日で自動停止(流出しても使い続けられない)。
const verify = process.argv.includes('--verify');
const VERIFY_DAYS = 14;

const TARGETS = {
  poc: { entry: 'src/mobile/poc/index.ts', name: 'StockAssist-Mobile-PoC', title: 'Stock Assist Mobile (PoC)', suffix: '-poc', desc: '限定商品の販売開始を見逃さないための購入支援パネル(非公式・PoC)。通知とカウントダウンのみ。' },
  licensecheck: { entry: 'src/mobile/licensecheck/index.ts', name: 'StockAssist-LicenseCheck', title: 'Stock Assist ライセンス認証 実機検証(検証用)', suffix: '-check', desc: '実機で、保存・暗号鍵・通信が使えるかを確認するための検証用スクリプトです(販売物ではありません)。' },
  release: { entry: 'src/mobile/userscript/index.ts', name: 'StockAssist-Mobile', title: 'Stock Assist Mobile', suffix: '', desc: '限定商品の販売開始を見逃さないための購入支援ツール(非公式)。カウントダウン・通知・表示補助・デモモード。決済は必ずご自身で行います。' },
};
// お店ごとの配布物。mellojoy は、分ける前とまったく同じ出力(名前・対象ドメイン・版番号)
const STORES = {
  mellojoy: { hosts: ['www.mellojoyjapan.com'], name: '', title: null, desc: null, namespace: 'stock-assist', productId: 'stock-assist-mobile', version: pkg.version },
  chiikawa: {
    hosts: ['chiikawamarket.jp'],
    name: '-Chiikawa',
    title: 'Stock Assist Mobile(ちいかわマーケット版)',
    desc: '販売開始を見逃さないための購入支援ツール(非公式・ちいかわマーケット用)。カウントダウン・通知・表示補助。決済は必ずご自身で行います。',
    namespace: 'stock-assist-chiikawa',
    productId: 'stock-assist-chiikawa',
    version: pkg.storeVersions?.chiikawa ?? '1.0.0',
  },
};
const storeArg = process.argv.find((a) => a.startsWith('--store='));
const storeId = storeArg ? storeArg.slice('--store='.length) : 'mellojoy';
const store = STORES[storeId];
if (!store) throw new Error(`unknown store: ${storeId}`);
if (storeId !== 'mellojoy' && target !== 'release') throw new Error('--store は release だけで使えます');

const t0 = TARGETS[target];
if (!t0) throw new Error(`unknown target: ${target}`);
const t = { ...t0, name: `${t0.name}${store.name}`, title: store.title ?? t0.title, desc: store.desc ?? t0.desc };
const version = store.version;

const isDevBuild = dev || devlic;
const enforce = target === 'release' && !verify && (!isDevBuild || devlic);
const verifyExpiresAt = verify ? Date.now() + VERIFY_DAYS * 86_400_000 : 0;
// 検証用スクリプトは、所有者が実機で試すため、本番のドメインだけで動かす(--dev を付けた場合のみ localhost も追加)

// 本番の対象ドメイン。検証用ビルドのときだけ検証用ホストを追加する。
const PROD_HOSTS = store.hosts;
const DEV_HOSTS = ['localhost', '127.0.0.1'];
const hosts = isDevBuild ? [...PROD_HOSTS, ...DEV_HOSTS] : PROD_HOSTS;

let api = '';
let pubkey = '{}';
if (enforce && !isDevBuild) {
  api = process.env.LICENSE_API_URL ?? '';
  const keyFile = process.env.LICENSE_PUBLIC_JWK_FILE;
  if (!/^https:\/\/[^/\s]+$/.test(api.replace(/\/+$/, ''))) throw new Error('販売用ビルドには LICENSE_API_URL (https://…) が必要です');
  if (!keyFile) throw new Error('販売用ビルドには LICENSE_PUBLIC_JWK_FILE (公開鍵) が必要です');
  const jwk = JSON.parse(readFileSync(keyFile, 'utf8').replace(/^﻿/, ''));
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || jwk.d) throw new Error('公開鍵の形式が正しくありません(秘密鍵 "d" が含まれている場合は、絶対に埋め込めません)');
  pubkey = JSON.stringify({ kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y });
}
// 実機検証用スクリプト(licensecheck)は、本番の認証サーバーへの通信確認のため、URL を埋め込み @connect に入れる(任意)
if (target === 'licensecheck' && process.env.LICENSE_API_URL) {
  api = process.env.LICENSE_API_URL.replace(/\/+$/, '');
  if (!/^https:\/\/[^/\s]+$/.test(api)) throw new Error('LICENSE_API_URL は https://ホスト名 の形式にしてください');
}
const productId = process.env.PRODUCT_ID ?? store.productId;
const support = process.env.SUPPORT_CONTACT ?? 'noteの購入ページに記載のお問い合わせ先までご連絡ください。';
const distId = process.env.DIST_ID ?? '';

// ビルドごとに違う識別子(日時)。画面の「使い方」タブとログ・診断情報に表示して、どのファイルで起きたことか分かるようにする。
// 配布する版には、必ず、これと版番号を CHANGELOG.md に記録する(docs/VERSIONING.md)。
const d0 = new Date();
const p2 = (n) => String(n).padStart(2, '0');
const buildId = `${d0.getFullYear()}${p2(d0.getMonth() + 1)}${p2(d0.getDate())}-${p2(d0.getHours())}${p2(d0.getMinutes())}`;

const outDir = join(root, 'dist-mobile');
mkdirSync(outDir, { recursive: true });

await build({
  configFile: false,
  root,
  logLevel: 'warn',
  define: {
    __DEV__: JSON.stringify(isDevBuild),
    __ALLOWED_HOSTS__: JSON.stringify(hosts),
    __VERSION__: JSON.stringify(`${version}${t.suffix}`),
    __STORE__: JSON.stringify(storeId),
    __BUILD_ID__: JSON.stringify(buildId),
    __LICENSE_ENFORCE__: JSON.stringify(enforce),
    __VERIFY_EXPIRES__: JSON.stringify(verifyExpiresAt),
    __LICENSE_API__: JSON.stringify(api),
    __LICENSE_PUBKEY__: JSON.stringify(pubkey),
    __PRODUCT_ID__: JSON.stringify(productId),
    __SUPPORT__: JSON.stringify(support),
  },
  build: {
    outDir,
    emptyOutDir: false,
    minify: !isDevBuild,
    target: 'safari15',
    lib: { entry: join(root, t.entry), formats: ['iife'], name: 'StockAssistMobile', fileName: () => '__body.js' },
  },
});

let body = readFileSync(join(outDir, '__body.js'), 'utf8');

// 販売用ビルドだけ難読化する。解析のコストを上げる補助対策で、コピー防止の完全な手段ではない。
// 動作速度・互換性を損なう重い設定(制御フロー平坦化・自己防衛・デバッグ防止)は使わない。
const obfuscate = target === 'release' && !verify && ((!isDevBuild && !noObf) || process.argv.includes('--obfuscate'));
if (obfuscate) {
  body = JavaScriptObfuscator.obfuscate(body, {
    compact: true,
    identifierNamesGenerator: 'hexadecimal',
    renameGlobals: false,
    renameProperties: false,
    stringArray: true,
    stringArrayThreshold: 0.8,
    stringArrayEncoding: ['base64'],
    stringArrayWrappersCount: 1,
    splitStrings: false,
    controlFlowFlattening: false,
    deadCodeInjection: false,
    selfDefending: false,
    debugProtection: false,
    disableConsoleOutput: false,
    transformObjectKeys: false,
    numbersToExpressions: true,
    simplify: true,
    target: 'browser',
    sourceMap: false,
    log: false,
  }).getObfuscatedCode();
}

// 自動更新(v1.5.4): 販売用の版だけに、更新を取りに行く場所を入れる。同じスクリプトとして上書きされるので、認証の情報が残る。
// UPDATE_BASE_URL(例 https://assist-license.assist-tools-jp.workers.dev/dl)を渡したときだけ。置き場所の名前は製品ID。
const updateBase = (process.env.UPDATE_BASE_URL ?? '').replace(/\/+$/, '');
const sellable = enforce && obfuscate && !verify && !dev && !devlic;
if (updateBase && !/^https:\/\/[\w.-]+(\/[\w.-]+)*$/.test(updateBase)) throw new Error('UPDATE_BASE_URL は https:// の URL にしてください');
const updateLines = updateBase && sellable ? [`// @updateURL    ${updateBase}/${productId}.meta.js`, `// @downloadURL  ${updateBase}/${productId}.user.js`] : [];
const connect = (enforce || target === 'licensecheck') && api ?[`// @connect      ${new URL(api).hostname}`] : [];
const header = [
  '// ==UserScript==',
  `// @name         ${verify ? (store.title ? `${store.title}(実機検証版・販売不可)` : 'Stock Assist Mobile(実機検証版・販売不可)') : t.title}`,
  `// @namespace    ${store.namespace}`,
  `// @version      ${version}${t.suffix}`,
  `// @description  ${t.desc}`,
  ...hosts.map((h) => `// @match        ${h === 'localhost' || h === '127.0.0.1' ? 'http' : 'https'}://${h}/*`),
  '// @run-at       document-end',
  '// @noframes',
  '// @grant        GM.getValue',
  '// @grant        GM.setValue',
  '// @grant        GM.deleteValue',
  '// @grant        GM_getValue',
  '// @grant        GM_setValue',
  '// @grant        GM_deleteValue',
  ...(enforce || target === 'licensecheck' ? ['// @grant        GM.xmlHttpRequest', '// @grant        GM_xmlhttpRequest', ...connect] : []),
  ...updateLines,
  '// ==/UserScript==',
  ...(distId ? [`// distribution-id: ${distId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40)}`] : []),
  '',
].join('\n');

const suffix = verify ? '-VERIFY' : (dev ? '.dev' : devlic ? '.devlic' : '') + (isDevBuild && obfuscate ? '.obf' : '');
const file = join(outDir, `${t.name}${suffix}.user.js`);
writeFileSync(file, header + body, 'utf8');
// 更新の確認用に、見出しだけのファイルも作る(Userscripts は、これで版を比べてから本体を取る)
if (updateLines.length > 0) writeFileSync(join(outDir, `${t.name}${suffix}.meta.js`), header, 'utf8');
console.log(`built ${file} (${Buffer.byteLength(header + body)} bytes)${enforce ? ' [license]' : ''}${obfuscate ? ' [obfuscated]' : ''}`);
