// ライセンス署名用の鍵ペア(ECDSA P-256)を作る。
//   node scripts/license-keys.mjs <出力フォルダ>
// 出力:
//   <出力フォルダ>/signing-private.jwk.json  ← 秘密鍵。絶対に公開・コミットしない。wrangler secret として登録する
//   <出力フォルダ>/signing-public.jwk.json   ← 公開鍵。販売用ビルドに埋め込む(公開してよい)
//   <出力フォルダ>/pepper.txt                ← ハッシュ用のペッパー(秘密)。wrangler secret として登録する
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomBytes, webcrypto } from 'node:crypto';

// --signing-only: 署名鍵だけを作り直す(pepper.txt は作らない)。
//   ペッパーは、変えると発行済みの全ライセンスのキーが照合できなくなる(= 全員の再発行が必要になる)ため、
//   署名鍵の交換のときは、これまでの pepper.txt をそのまま使うこと。
const signingOnly = process.argv.includes('--signing-only');
const out = resolve(process.argv.slice(2).find((a) => !a.startsWith('--')) ?? 'license-secrets');
if (existsSync(join(out, 'signing-private.jwk.json'))) {
  console.error(`既に鍵があります: ${out}\n上書きすると、発行済みのトークンがすべて無効になります。意図する場合は先にフォルダを移動してください。`);
  process.exit(1);
}
mkdirSync(out, { recursive: true });
const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const priv = await webcrypto.subtle.exportKey('jwk', pair.privateKey);
const pub = await webcrypto.subtle.exportKey('jwk', pair.publicKey);
writeFileSync(join(out, 'signing-private.jwk.json'), JSON.stringify(priv));
writeFileSync(join(out, 'signing-public.jwk.json'), JSON.stringify({ kty: 'EC', crv: 'P-256', x: pub.x, y: pub.y }));
if (!signingOnly) writeFileSync(join(out, 'pepper.txt'), randomBytes(48).toString('base64url'));
console.log(`鍵を作成しました: ${out}${signingOnly ? '(署名鍵のみ。pepper.txt は作っていません。これまでのものを使い続けてください)' : ''}`);
console.log('秘密鍵(signing-private.jwk.json)と pepper.txt は秘密です。Git・販売ファイル・チャットに貼らないでください。');
