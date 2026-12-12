import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { b64urlEncode, utf8 } from '../../src/license/shared/encoding';
import { signingInput } from '../../src/license/shared/protocol';
import type { AdminVerifier } from '../../src/license/server/access';
import type { Db } from '../../src/license/server/db';
import { createHandler } from '../../src/license/server/handler';
import { LicenseService } from '../../src/license/server/service';
import { importPrivateJwk, importPublicJwk } from '../../src/license/shared/token';

/** node:sqlite を D1 と同じインターフェースに合わせる(SQL は本番と同じものを使う) */
export function sqliteDb(): { db: Db; raw: DatabaseSync } {
  const raw = new DatabaseSync(':memory:');
  raw.exec(readFileSync(resolve('license-server/migrations/0001_init.sql'), 'utf8'));
  const db: Db = {
    async run(sql, ...p) {
      const r = raw.prepare(sql).run(...(p as never[]));
      return { changes: Number(r.changes) };
    },
    async first<T>(sql: string, ...p: unknown[]) {
      return (raw.prepare(sql).get(...(p as never[])) as T | undefined) ?? null;
    },
    async all<T>(sql: string, ...p: unknown[]) {
      return raw.prepare(sql).all(...(p as never[])) as T[];
    },
  };
  return { db, raw };
}

export async function genServerKeys() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const privJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const pubJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  return { privJwk, pubJwk, signingKey: await importPrivateJwk(privJwk), verifyKey: await importPublicJwk(pubJwk) };
}

export interface Rig {
  service: LicenseService;
  handler: (req: Request) => Promise<Response>;
  raw: DatabaseSync;
  clock: { t: number };
  pubJwk: JsonWebKey;
  verifyKey: CryptoKey;
  admin: { allowed: boolean };
}

export async function makeRig(start = Date.UTC(2026, 11, 2, 3, 0, 0)): Promise<Rig> {
  const { db, raw } = sqliteDb();
  const keys = await genServerKeys();
  const clock = { t: start };
  const service = new LicenseService(db, { signingKey: keys.signingKey, pepper: 'test-pepper-test-pepper-test-pepper', now: () => clock.t });
  await service.createProduct({ id: 'stock-assist-mobile', name: 'Stock Assist Mobile', features: ['assist', 'demo'], currentVersion: '1.0.0' });
  const admin = { allowed: true };
  const verifier: AdminVerifier = async () => (admin.allowed ? { email: 'admin@example.test' } : null);
  const handler = createHandler({ service, adminVerifier: verifier, clientIp: (r) => r.headers.get('x-test-ip') ?? '203.0.113.1' });
  return { service, handler, raw, clock, pubJwk: keys.pubJwk, verifyKey: keys.verifyKey, admin };
}

/** 端末(インストール)の代わり。鍵ペアとインストールIDを持ち、チャレンジに署名できる。 */
export class FakeDevice {
  iid: string;
  pair!: CryptoKeyPair;
  publicJwk!: JsonWebKey;
  constructor(iid?: string) {
    this.iid = iid ?? Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
  }
  static async create(iid?: string) {
    const d = new FakeDevice(iid);
    d.pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
    d.publicJwk = await crypto.subtle.exportKey('jwk', d.pair.publicKey);
    return d;
  }
  async sign(nonce: string, productId = 'stock-assist-mobile', iid = this.iid): Promise<string> {
    const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, this.pair.privateKey, utf8(signingInput(nonce, iid, productId))));
    return b64urlEncode(sig);
  }
}

export async function call(rig: Rig, path: string, body: unknown, ip = '203.0.113.1') {
  const res = await rig.handler(new Request(`https://license.test/api/v1/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-ip': ip }, body: JSON.stringify(body) }));
  return { status: res.status, body: (await res.json()) as Record<string, any>, headers: res.headers };
}
