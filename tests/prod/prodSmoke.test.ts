// 本番の認証サーバーに対する通し確認(PC から。管理画面は使わない)。
//   npm run test:prod   (環境変数 PROD_URL / PROD_PUBLIC_JWK_FILE / PROD_PEPPER_FILE が必要。scripts/prod-smoke.mjs が設定して実行する)
// 流れ: テスト用ライセンスを本番 D1 に直接作る → 端末A認証 → 端末Bは拒否 → Aの更新 → Aの登録解除 → Bが認証 → B解除 → 後片付け(テスト行を削除)
// 注意: 本番の D1 に書く。作ったテスト行は最後に必ず消す(失敗時も finally で消す)。実機の iPhone での確認の代わりにはならない。
import { execFileSync } from 'node:child_process';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LicenseClient } from '../../src/license/client/client';
import { createKeyStore } from '../../src/license/client/keystore';
import { createTransport } from '../../src/license/client/transport';
import { hmacHex } from '../../src/license/shared/encoding';
import { generateLicenseKey, keyHint, normalizeKey } from '../../src/license/shared/keyformat';
import { createKv } from '../../src/mobile/storage/kv';

const URL_ = process.env.PROD_URL ?? '';
const PRODUCT = process.env.PROD_PRODUCT_ID ?? 'stock-assist-mobile';
const pubJwk = JSON.parse(readFileSync(process.env.PROD_PUBLIC_JWK_FILE ?? 'license-secrets/prod/signing-public.jwk.json', 'utf8').replace(/^﻿/, '')) as JsonWebKey;
const pepper = readFileSync(process.env.PROD_PEPPER_FILE ?? 'license-secrets/prod/pepper.txt', 'utf8').trim();

function d1(sql: string): string {
  const f = join(tmpdir(), `prod-smoke-${Date.now()}-${Math.random().toString(16).slice(2)}.sql`);
  writeFileSync(f, sql);
  try {
    return execFileSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['wrangler', 'd1', 'execute', 'DB', '--remote', '--config', 'license-server/wrangler.toml', `--file=${f}`], { stdio: 'pipe', shell: process.platform === 'win32', encoding: 'utf8' });
  } finally {
    unlinkSync(f);
  }
}

function device() {
  const kv = createKv({});
  const keyStore = createKeyStore(kv, undefined);
  const client = new LicenseClient({ kv, keyStore, transport: createTransport({}), apiBase: URL_, productId: PRODUCT, serverPublicJwk: pubJwk });
  return { kv, keyStore, client };
}

describe.skipIf(!URL_)('本番の認証サーバー(PC からの通し確認)', () => {
  it('発行 → 認証 → 別端末は拒否 → 解除 → 別端末が認証 → 後片付け', { timeout: 300_000 }, async () => {
    const id = `prodtest${Date.now().toString(16)}`;
    const key = generateLicenseKey();
    const hash = await hmacHex(pepper, `key|${normalizeKey(key)}`);
    const now = Date.now();
    const log: string[] = [];
    d1(`INSERT INTO licenses (id, product_id, key_hash, key_hint, status, max_installations, purchase_reference, distribution_id, note, issued_at) VALUES ('${id}', '${PRODUCT}', '${hash}', '${keyHint(key)}', 'unused', 1, NULL, NULL, 'PROD-SMOKE-TEST(削除予定)', ${now});`);
    log.push('テスト用ライセンスを本番D1に作成');
    try {
      const a = device();
      const b = device();

      const r1 = await a.client.activate(key);
      expect(r1.ok, JSON.stringify(r1)).toBe(true);
      expect((await a.client.status()).state).toBe('licensed');
      log.push('端末Aの認証: OK(状態=有効)');

      const r2 = await b.client.activate(key);
      expect(r2.ok).toBe(false);
      expect((await b.client.status()).state).not.toBe('licensed');
      log.push(`端末Bの認証: 拒否された(${(r2 as { error?: string }).error ?? '?'})`);

      const rf = await a.client.refresh();
      expect(rf.ok, JSON.stringify(rf)).toBe(true);
      log.push('端末Aの更新(チャレンジ・署名): OK');

      const rel = await a.client.release();
      expect(rel.ok, JSON.stringify(rel)).toBe(true);
      log.push('端末Aの登録解除: OK');

      const r3 = await b.client.activate(key);
      expect(r3.ok, JSON.stringify(r3)).toBe(true);
      expect((await b.client.status()).state).toBe('licensed');
      log.push('端末Bの認証(Aの解除後): OK');

      // 登録解除は、1つのライセンスにつき30日に1回まで。直前にAが解除したので、Bの解除は断られるのが正しい動作
      const relB = await b.client.release();
      expect(relB.ok).toBe(false);
      log.push(`端末Bの登録解除: 断られた(30日に1回の制限。期待どおり。${(relB as { error?: string }).error ?? '?'})`);
    } finally {
      d1(
        `DELETE FROM activation_events WHERE license_id = '${id}'; DELETE FROM reset_requests WHERE license_id = '${id}'; DELETE FROM installations WHERE license_id = '${id}'; DELETE FROM licenses WHERE id = '${id}';`,
      );
      log.push('テスト行を削除');
      // eslint-disable-next-line no-console
      console.log('\n' + log.join('\n'));
    }
  });
});
