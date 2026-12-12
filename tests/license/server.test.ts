import { describe, expect, it } from 'vitest';
import { generateLicenseKey, maskKey, normalizeKey } from '../../src/license/shared/keyformat';
import { signToken, verifyTokenSignature, type TokenPayload } from '../../src/license/shared/token';
import { FakeDevice, call, makeRig, type Rig } from './harness';

const PID = 'stock-assist-mobile';
const DAY = 86_400_000;

async function issue(rig: Rig, ref?: string) {
  const r = await rig.service.issueLicense({ productId: PID, ...(ref ? { purchaseReference: ref } : {}) });
  if (!r.ok) throw new Error('issue failed');
  return r;
}
const activate = (rig: Rig, key: string, d: FakeDevice, ip?: string) =>
  call(rig, 'license/activate', { key, productId: PID, installationId: d.iid, publicKey: d.publicJwk }, ip);

async function proof(rig: Rig, d: FakeDevice, ip?: string) {
  const ch = await call(rig, 'license/challenge', { installationId: d.iid, productId: PID }, ip);
  expect(ch.status).toBe(200);
  const nonce = ch.body['nonce'] as string;
  return { installationId: d.iid, productId: PID, nonce, signature: await d.sign(nonce) };
}

describe('ライセンスキー', () => {
  it('形式 SAM-XXXX-XXXX-XXXX-XXXX、重複なし、推測できない乱数', () => {
    const keys = new Set<string>();
    for (let i = 0; i < 2000; i++) {
      const k = generateLicenseKey();
      expect(k).toMatch(/^SAM(-[0-9A-HJKMNP-TV-Z]{4}){4}$/);
      keys.add(k);
    }
    expect(keys.size).toBe(2000);
    // 連番ではない: 隣り合う値の先頭文字が毎回同じにならない
    const heads = new Set([...keys].slice(0, 200).map((k) => k.slice(4, 6)));
    expect(heads.size).toBeGreaterThan(50);
  });
  it('入力の揺れを吸収し、形式違いは拒否する', () => {
    const k = generateLicenseKey();
    expect(normalizeKey(k.toLowerCase().replace(/-/g, ' '))).toBe(k);
    expect(normalizeKey('SAM-0000-0000-0000-000O')).toBe('SAM-0000-0000-0000-0000'); // O→0
    expect(normalizeKey('')).toBeNull();
    expect(normalizeKey('ABC-1234')).toBeNull();
    expect(normalizeKey('SAM-0000-0000-0000-000U')).toBeNull(); // U は使わない文字
  });
  it('マスク表示は末尾4文字のみ', () => {
    expect(maskKey('SAM-ABCD-EFGH-JKMN-PQRS')).toBe('SAM-****-****-****-PQRS');
  });
});

describe('初回認証・1インストール制限', () => {
  it('未使用ライセンスで初回認証 → 成功し、署名付きトークンが返る', async () => {
    const rig = await makeRig();
    const lic = await issue(rig);
    const d = await FakeDevice.create();
    const r = await activate(rig, lic.key, d);
    expect(r.status).toBe(200);
    expect(r.body['ok']).toBe(true);
    const p = await verifyTokenSignature(r.body['token'], rig.verifyKey);
    expect(p).toMatchObject({ v: 1, pid: PID, iid: d.iid, lid: lic.id, feat: ['assist', 'demo'] });
    expect(p!.exp - p!.iat).toBe(86_400);
    expect(r.body['keyHint']).toBe(lic.keyHint);
    expect((await rig.service.getLicense(lic.id))!['license']).toMatchObject({ status: 'active' });
  });

  it('同じ環境での再認証は成功する(冪等)', async () => {
    const rig = await makeRig();
    const lic = await issue(rig);
    const d = await FakeDevice.create();
    expect((await activate(rig, lic.key, d)).status).toBe(200);
    expect((await activate(rig, lic.key, d)).status).toBe(200);
    expect(rig.raw.prepare("SELECT COUNT(*) n FROM installations WHERE status='active'").get()).toEqual({ n: 1 });
  });

  it('別の環境で同じキーを使うと拒否(日本語の案内つき)・疑いとして記録', async () => {
    const rig = await makeRig();
    const lic = await issue(rig);
    expect((await activate(rig, lic.key, await FakeDevice.create())).status).toBe(200);
    const b = await activate(rig, lic.key, await FakeDevice.create(), '198.51.100.7');
    expect(b.status).toBe(409);
    expect(b.body['error']).toBe('already_registered');
    expect(b.body['message']).toContain('既に別の端末環境で登録されています');
    const sus = await rig.service.listEvents({ suspicious: true });
    expect(sus.some((e) => e['result'] === 'already_registered')).toBe(true);
  });

  it('同じインストールIDでも公開鍵が違えば別環境として拒否(鍵の差し替え対策)', async () => {
    const rig = await makeRig();
    const lic = await issue(rig);
    const a = await FakeDevice.create();
    await activate(rig, lic.key, a);
    const imposter = await FakeDevice.create(a.iid);
    expect((await activate(rig, lic.key, imposter)).body['error']).toBe('already_registered');
  });

  it('無効なキー・形式違い・他製品のキーは拒否(理由を区別しない)', async () => {
    const rig = await makeRig();
    const d = await FakeDevice.create();
    for (const key of [generateLicenseKey(), 'nonsense', '']) {
      const r = await activate(rig, key, d);
      expect(r.body['error']).toBe('invalid_license');
    }
    const lic = await issue(rig);
    const r = await call(rig, 'license/activate', { key: lic.key, productId: 'other-product', installationId: d.iid, publicKey: d.publicJwk });
    expect(r.body['error']).toBe('invalid_license');
  });

  it('不正な入力(インストールID・公開鍵)は 400', async () => {
    const rig = await makeRig();
    const lic = await issue(rig);
    const d = await FakeDevice.create();
    expect((await call(rig, 'license/activate', { key: lic.key, productId: PID, installationId: 'short', publicKey: d.publicJwk })).status).toBe(400);
    expect((await call(rig, 'license/activate', { key: lic.key, productId: PID, installationId: d.iid, publicKey: { kty: 'EC', crv: 'P-256', x: 'a', y: 'b' } })).status).toBe(400);
    expect((await call(rig, 'license/activate', { key: lic.key, productId: PID, installationId: d.iid })).status).toBe(400);
  });

  it('2台から同時に初回認証しても、片方だけが成功する', async () => {
    const rig = await makeRig();
    const lic = await issue(rig);
    const devices = await Promise.all(Array.from({ length: 6 }, () => FakeDevice.create()));
    const results = await Promise.all(devices.map((d, i) => activate(rig, lic.key, d, `192.0.2.${i + 1}`)));
    expect(results.filter((r) => r.status === 200).length).toBe(1);
    expect(results.filter((r) => r.body['error'] === 'already_registered').length).toBe(5);
    expect(rig.raw.prepare("SELECT COUNT(*) n FROM installations WHERE license_id=? AND status='active'").get(lic.id)).toEqual({ n: 1 });
  });

  it('DB レベルでも、同じライセンスに有効な登録を2つ作れない(サーバーのコードを通さない直接挿入)', async () => {
    const rig = await makeRig();
    const lic = await issue(rig);
    const ins = (iid: string) => rig.raw.prepare("INSERT INTO installations (id, license_id, installation_id, public_key, slot, activated_at, status) VALUES (?, ?, ?, '{}', 0, 1, 'active')").run(iid, lic.id, iid);
    ins('a'.repeat(32));
    expect(() => ins('b'.repeat(32))).toThrow(/UNIQUE/);
  });

  it('同じインストールIDが別のライセンスで同時に有効になれない', async () => {
    const rig = await makeRig();
    const l1 = await issue(rig);
    const l2 = await issue(rig);
    const d = await FakeDevice.create();
    expect((await activate(rig, l1.key, d)).status).toBe(200);
    const r = await activate(rig, l2.key, d);
    expect(r.status).toBe(409);
    expect(r.body['error']).toBe('installation_conflict');
  });

  it('キーの平文はデータベースに保存されない(ハッシュ+末尾4文字のみ)', async () => {
    const rig = await makeRig();
    const lic = await issue(rig);
    const dump = JSON.stringify(rig.raw.prepare('SELECT * FROM licenses').all());
    expect(dump).not.toContain(lic.key);
    expect(dump).not.toContain(lic.key.replace(/-/g, ''));
    const row = rig.raw.prepare('SELECT key_hash, key_hint FROM licenses').get() as { key_hash: string; key_hint: string };
    expect(row.key_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.key_hint).toBe(lic.keyHint);
  });

  it('IP が変わっても(利用者の通信環境の変化)、それだけでは拒否・疑い扱いにしない', async () => {
    const rig = await makeRig();
    const lic = await issue(rig);
    const d = await FakeDevice.create();
    expect((await activate(rig, lic.key, d, '203.0.113.5')).status).toBe(200);
    expect((await activate(rig, lic.key, d, '198.51.100.99')).status).toBe(200);
    expect((await rig.service.listEvents({ suspicious: true })).length).toBe(0);
  });
});

describe('継続認証(チャレンジ・署名)', () => {
  async function registered() {
    const rig = await makeRig();
    const lic = await issue(rig);
    const d = await FakeDevice.create();
    await activate(rig, lic.key, d);
    return { rig, lic, d };
  }

  it('チャレンジに署名して認証 → 新しいトークン。ナンスは1回しか使えない', async () => {
    const { rig, d } = await registered();
    const p = await proof(rig, d);
    const r = await call(rig, 'license/verify', p);
    expect(r.status).toBe(200);
    expect(await verifyTokenSignature(r.body['token'], rig.verifyKey)).toMatchObject({ iid: d.iid });
    const again = await call(rig, 'license/verify', p); // 使用済みチャレンジの再利用(リプレイ)
    expect(again.status).toBe(400);
    expect(again.body['error']).toBe('challenge_invalid');
  });

  it('refresh も同じ検証で動く', async () => {
    const { rig, d } = await registered();
    expect((await call(rig, 'license/refresh', await proof(rig, d))).status).toBe(200);
  });

  it('期限切れのチャレンジは拒否', async () => {
    const { rig, d } = await registered();
    const p = await proof(rig, d);
    rig.clock.t += 121_000;
    expect((await call(rig, 'license/verify', p)).body['error']).toBe('challenge_invalid');
  });

  it('不正な署名は拒否され、疑いとして記録される(ナンスは消費される)', async () => {
    const { rig, d } = await registered();
    const other = await FakeDevice.create(d.iid); // 同じIDだが別の秘密鍵 = 盗んだインストールIDだけでは通らない
    const ch = await call(rig, 'license/challenge', { installationId: d.iid, productId: PID });
    const bad = { installationId: d.iid, productId: PID, nonce: ch.body['nonce'], signature: await other.sign(ch.body['nonce']) };
    const r = await call(rig, 'license/verify', bad);
    expect(r.status).toBe(401);
    expect(r.body['error']).toBe('signature_invalid');
    expect((await rig.service.listEvents({ suspicious: true })).some((e) => e['result'] === 'signature_invalid')).toBe(true);
    // 同じナンスは使い回せない
    expect((await call(rig, 'license/verify', { ...bad, signature: await d.sign(ch.body['nonce']) })).body['error']).toBe('challenge_invalid');
  });

  it('別のインストールのナンス・別の製品IDに束縛された署名は通らない', async () => {
    const { rig, d } = await registered();
    const ch = await call(rig, 'license/challenge', { installationId: d.iid, productId: PID });
    const wrongProduct = await d.sign(ch.body['nonce'], 'other');
    expect((await call(rig, 'license/verify', { installationId: d.iid, productId: PID, nonce: ch.body['nonce'], signature: wrongProduct })).body['error']).toBe('signature_invalid');
    const e = await FakeDevice.create();
    const ch2 = await call(rig, 'license/challenge', { installationId: e.iid, productId: PID });
    expect((await call(rig, 'license/verify', { installationId: d.iid, productId: PID, nonce: ch2.body['nonce'], signature: await d.sign(ch2.body['nonce']) })).body['error']).toBe('challenge_invalid');
  });

  it('未登録の環境は認証できない(ファイルだけをコピーしても使えない)', async () => {
    const rig = await makeRig();
    const stranger = await FakeDevice.create();
    const r = await call(rig, 'license/verify', await proof(rig, stranger));
    expect(r.body['error']).toBe('not_registered');
  });

  it('無効化・停止・返金済みのライセンスは、認証更新も新規認証も拒否される', async () => {
    for (const action of ['revoke', 'suspend', 'refund'] as const) {
      const { rig, lic, d } = await registered();
      expect((await rig.service.setStatus(lic.id, action, 'admin')).ok).toBe(true);
      const r = await call(rig, 'license/verify', await proof(rig, d));
      expect(r.body['error']).toBe('license_disabled');
      const fresh = await FakeDevice.create();
      expect((await activate(rig, lic.key, fresh)).body['error']).toBe('license_disabled');
    }
  });

  it('利用再開(restore)後は認証できる。返金済みは再開できない', async () => {
    const { rig, lic, d } = await registered();
    await rig.service.setStatus(lic.id, 'suspend', 'admin');
    await rig.service.setStatus(lic.id, 'restore', 'admin');
    expect((await call(rig, 'license/verify', await proof(rig, d))).status).toBe(200);
    await rig.service.setStatus(lic.id, 'refund', 'admin');
    expect((await rig.service.setStatus(lic.id, 'restore', 'admin')).ok).toBe(false);
  });

  it('チャレンジの大量要求・認証の大量要求にレート制限がかかる', async () => {
    const { rig, d } = await registered();
    let limited = 0;
    for (let i = 0; i < 70; i++) {
      const r = await call(rig, 'license/challenge', { installationId: d.iid, productId: PID }, '198.51.100.20');
      if (r.status === 429) limited++;
    }
    expect(limited).toBeGreaterThan(0);

    const rig2 = await makeRig();
    const lic = await issue(rig2);
    const codes: number[] = [];
    for (let i = 0; i < 20; i++) codes.push((await activate(rig2, generateLicenseKey(), await FakeDevice.create(), '198.51.100.30')).status);
    expect(codes).toContain(429); // 総当たり
    void lic;
  });

  it('同じキーを狙う総当たり(別IPから)も、キー単位で制限される', async () => {
    const rig = await makeRig();
    const lic = await issue(rig);
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      // 先に登録して、別環境からの要求を繰り返す
      if (i === 0) await activate(rig, lic.key, await FakeDevice.create(), '192.0.2.200');
      statuses.push((await activate(rig, lic.key, await FakeDevice.create(), `192.0.2.${i + 1}`)).status);
    }
    expect(statuses).toContain(429);
  });

  it('短時間の認証失敗が続くと「疑い」に印が付く', async () => {
    const rig = await makeRig();
    for (let i = 0; i < 6; i++) await activate(rig, generateLicenseKey(), await FakeDevice.create(), '198.51.100.40');
    expect((await rig.service.listEvents({ suspicious: true })).length).toBeGreaterThan(0);
  });
});

describe('機種変更(登録解除)', () => {
  it('旧端末で署名して解除 → 新しい環境で認証でき、旧端末の更新は拒否される', async () => {
    const rig = await makeRig();
    const lic = await issue(rig);
    const a = await FakeDevice.create();
    await activate(rig, lic.key, a);
    const rel = await call(rig, 'license/release', await proof(rig, a));
    expect(rel.status).toBe(200);
    const b = await FakeDevice.create();
    expect((await activate(rig, lic.key, b)).status).toBe(200);
    expect((await call(rig, 'license/verify', await proof(rig, a))).body['error']).toBe('not_registered');
    expect((await call(rig, 'license/verify', await proof(rig, b))).status).toBe(200);
  });

  it('ライセンスキーだけを知る第三者は解除できない(署名が必要)', async () => {
    const rig = await makeRig();
    const lic = await issue(rig);
    const a = await FakeDevice.create();
    await activate(rig, lic.key, a);
    const thief = await FakeDevice.create();
    const ch = await call(rig, 'license/challenge', { installationId: a.iid, productId: PID });
    const r = await call(rig, 'license/release', { installationId: a.iid, productId: PID, nonce: ch.body['nonce'], signature: await thief.sign(ch.body['nonce'], PID, a.iid) });
    expect(r.body['error']).toBe('signature_invalid');
    expect((await activate(rig, lic.key, await FakeDevice.create())).body['error']).toBe('already_registered');
  });

  it('自主解除は30日に1回まで。30日たてば再び可能', async () => {
    const rig = await makeRig();
    const lic = await issue(rig);
    const a = await FakeDevice.create();
    await activate(rig, lic.key, a);
    expect((await call(rig, 'license/release', await proof(rig, a))).status).toBe(200);
    const b = await FakeDevice.create();
    await activate(rig, lic.key, b);
    rig.clock.t += 5 * DAY;
    expect((await call(rig, 'license/release', await proof(rig, b))).body['error']).toBe('reset_cooldown');
    rig.clock.t += 26 * DAY;
    expect((await call(rig, 'license/release', await proof(rig, b))).status).toBe(200);
  });

  it('所有者の検証用のキー(購入の参照が OWNER- / TEST-)は、自主解除の回数を制限しない。ふつうの購入者のキーは、これまでどおり30日に1回', async () => {
    for (const ref of ['OWNER-20261209', 'TEST-001']) {
      const rig = await makeRig();
      const lic = await issue(rig, ref);
      let d = await FakeDevice.create();
      await activate(rig, lic.key, d);
      for (let i = 0; i < 3; i++) {
        expect((await call(rig, 'license/release', await proof(rig, d))).status).toBe(200);
        d = await FakeDevice.create();
        expect((await activate(rig, lic.key, d)).status).toBe(200);
        rig.clock.t += 60_000;
      }
      // 何度解除しても「疑い」の印は付けない
      expect((await rig.service.listEvents({ suspicious: true })).filter((e) => (e as { event_type?: string }).event_type === 'release')).toHaveLength(0);
    }
    const rig = await makeRig();
    const lic = await issue(rig, 'note-12345');
    const a = await FakeDevice.create();
    await activate(rig, lic.key, a);
    expect((await call(rig, 'license/release', await proof(rig, a))).status).toBe(200);
    const b = await FakeDevice.create();
    await activate(rig, lic.key, b);
    expect((await call(rig, 'license/release', await proof(rig, b))).body['error']).toBe('reset_cooldown');
  });

  it('端末紛失の申請: キーの有無を応答で区別せず、管理者が確認して解除できる', async () => {
    const rig = await makeRig();
    const lic = await issue(rig);
    const a = await FakeDevice.create();
    await activate(rig, lic.key, a);
    const ghost = await call(rig, 'license/reset-request', { key: generateLicenseKey(), productId: PID, reason: '紛失', contact: 'ghost@example.test' });
    const real = await call(rig, 'license/reset-request', { key: lic.key, productId: PID, reason: '機種変更前に端末を紛失', contact: 'user@example.test' });
    expect(ghost.body).toEqual(real.body); // 区別できない
    const pending = await rig.service.listResetRequests('pending');
    expect(pending.length).toBe(1);
    expect((await rig.service.adminReset(lic.id, 'admin')).ok).toBe(true);
    expect((await rig.service.listResetRequests('pending')).length).toBe(0);
    expect((await activate(rig, lic.key, await FakeDevice.create())).status).toBe(200);
  });

  it('再発行: 古いキーは使えなくなり、新しいキーで登録できる', async () => {
    const rig = await makeRig();
    const lic = await issue(rig);
    const a = await FakeDevice.create();
    await activate(rig, lic.key, a);
    const re = await rig.service.reissueLicense(lic.id);
    expect(re.ok && re.key !== lic.key).toBe(true);
    if (!re.ok) return;
    expect((await activate(rig, lic.key, await FakeDevice.create())).body['error']).toBe('invalid_license');
    expect((await call(rig, 'license/verify', await proof(rig, a))).body['error']).toBe('not_registered');
    expect((await activate(rig, re.key, await FakeDevice.create())).status).toBe(200);
  });
});

describe('発行・購入管理', () => {
  it('同じ購入(販売チャネル+購入参照)の二重発行を防ぐ', async () => {
    const rig = await makeRig();
    expect((await rig.service.issueLicense({ productId: PID, purchaseReference: 'note-1001' })).ok).toBe(true);
    const dup = await rig.service.issueLicense({ productId: PID, purchaseReference: 'note-1001' });
    expect(dup.ok).toBe(false);
    expect((await rig.service.issueLicense({ productId: PID, salesChannel: 'stripe', purchaseReference: 'note-1001' })).ok).toBe(true);
    expect(rig.raw.prepare('SELECT COUNT(*) n FROM licenses').get()).toEqual({ n: 2 });
  });
  it('存在しない製品・停止中の製品では発行できない', async () => {
    const rig = await makeRig();
    expect((await rig.service.issueLicense({ productId: 'nope' })).ok).toBe(false);
  });
  it('製品ごとに登録可能数を変えられる(別製品の再利用)', async () => {
    const rig = await makeRig();
    await rig.service.createProduct({ id: 'pc-edition', name: 'PC', maxInstallations: 2, features: ['assist'] });
    const lic = await rig.service.issueLicense({ productId: 'pc-edition' });
    if (!lic.ok) throw new Error();
    const act = (d: FakeDevice) => call(rig, 'license/activate', { key: lic.key, productId: 'pc-edition', installationId: d.iid, publicKey: d.publicJwk });
    const ds = await Promise.all([FakeDevice.create(), FakeDevice.create(), FakeDevice.create()]);
    const rs = await Promise.all(ds.map(act));
    expect(rs.filter((r) => r.status === 200).length).toBe(2);
  });
});

describe('HTTP と管理者API', () => {
  it('CORS(プリフライト)・メソッド・サイズ・未知のルート', async () => {
    const rig = await makeRig();
    const pre = await rig.handler(new Request('https://license.test/api/v1/license/activate', { method: 'OPTIONS' }));
    expect(pre.status).toBe(204);
    expect(pre.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect((await rig.handler(new Request('https://license.test/api/v1/license/activate', { method: 'GET' }))).status).toBe(405);
    const big = await rig.handler(new Request('https://license.test/api/v1/license/activate', { method: 'POST', body: 'x'.repeat(20_000) }));
    expect(big.status).toBe(400);
    expect((await rig.handler(new Request('https://license.test/api/v1/license/nope', { method: 'POST', body: '{}' }))).status).toBe(404);
    expect((await rig.handler(new Request('https://license.test/other'))).status).toBe(404);
    expect(pre.headers.get('Cache-Control')).toBe('no-store');
  });

  it('管理画面・管理APIは未認証だと拒否される', async () => {
    const rig = await makeRig();
    rig.admin.allowed = false;
    for (const [m, p] of [['GET', '/admin'], ['GET', '/api/v1/admin/stats'], ['GET', '/api/v1/admin/licenses'], ['POST', '/api/v1/admin/licenses'], ['GET', '/api/v1/admin/events'], ['POST', '/api/v1/admin/licenses/x/revoke']] as const) {
      const r = await rig.handler(new Request(`https://license.test${p}`, { method: m, ...(m === 'POST' ? { body: '{}' } : {}) }));
      expect(r.status, `${m} ${p}`).toBe(401);
    }
  });

  it('管理者APIの一連の操作(発行→一覧→詳細→停止→再開→CSV→統計)', async () => {
    const rig = await makeRig();
    // 管理画面(同じオリジンのページ)からの操作を再現するため Origin を付ける
    const adm = (path: string, init?: RequestInit) =>
      rig.handler(new Request(`https://license.test/api/v1/admin/${path}`, { ...init, headers: { Origin: 'https://license.test', ...(init?.headers as Record<string, string> | undefined) } }));
    const issued = await (await adm('licenses', { method: 'POST', body: JSON.stringify({ productId: PID, purchaseReference: 'note-2001', note: '=HYPERLINK("x")' }) })).json();
    expect(issued.ok).toBe(true);
    expect(issued.key).toMatch(/^SAM-/);
    const list = await (await adm('licenses?q=note-2001')).json();
    expect(list.licenses.length).toBe(1);
    expect(list.licenses[0].key_hint).toBe(issued.keyHint);
    expect(JSON.stringify(list)).not.toContain(issued.key); // 一覧にキーの平文は出ない
    const det = await (await adm(`licenses/${issued.id}`)).json();
    expect(det.license.id).toBe(issued.id);
    expect(JSON.stringify(det)).not.toContain(issued.key);
    // GET では状態を変えられない
    expect((await adm(`licenses/${issued.id}/revoke`)).status).toBe(404);
    expect((await (await adm(`licenses/${issued.id}/suspend`, { method: 'POST' })).json()).status).toBe('suspended');
    expect((await (await adm(`licenses/${issued.id}/restore`, { method: 'POST' })).json()).status).toBe('unused');
    const csvBytes = new Uint8Array(await (await adm('licenses/export.csv')).arrayBuffer());
    expect([...csvBytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]); // Excel で文字化けしないための BOM(text() は BOM を読み飛ばすためバイトで確認)
    expect(new TextDecoder().decode(csvBytes)).toContain('id,product_id');
    const stats = (await (await adm('stats')).json()).stats;
    expect(stats).toMatchObject({ issued: 1, unused: 1, sales: 1 });
    const dup = await adm('licenses', { method: 'POST', body: JSON.stringify({ productId: PID, purchaseReference: 'note-2001' }) });
    expect(dup.status).toBe(409);
  });

  it('管理者の変更操作(POST)は、他のサイトからは受け付けない(CSRF 対策)', async () => {
    const rig = await makeRig();
    const post = (headers: Record<string, string>) => rig.handler(new Request('https://license.test/api/v1/admin/licenses', { method: 'POST', headers, body: JSON.stringify({ productId: PID }) }));
    expect((await post({ Origin: 'https://evil.example' })).status).toBe(403);
    expect((await post({ 'Sec-Fetch-Site': 'cross-site' })).status).toBe(403);
    expect((await post({})).status).toBe(403); // 出所が分からない要求も拒否
    expect((await post({ Origin: 'https://license.test' })).status).toBe(201);
    expect((await post({ 'Sec-Fetch-Site': 'same-origin' })).status).toBe(201);
    expect(rig.raw.prepare('SELECT COUNT(*) n FROM licenses').get()).toEqual({ n: 2 }); // 拒否された分は作られていない
  });

  it('発行・再発行・却下は、誰が行ったかが履歴に残る', async () => {
    const rig = await makeRig();
    const r = await rig.service.issueLicense({ productId: PID, purchaseReference: 'note-3001', admin: 'owner@example.test' });
    if (!r.ok) throw new Error();
    await rig.service.reissueLicense(r.id, 'owner@example.test');
    const types = rig.raw.prepare("SELECT event_type, detail FROM activation_events WHERE license_id = ? ORDER BY id").all(r.id) as { event_type: string; detail: string }[];
    expect(types.map((e) => e.event_type)).toEqual(['admin_issue', 'admin_reissue']);
    expect(types.every((e) => e.detail === 'owner@example.test')).toBe(true);
  });

  it('機種変更の申請: 連絡先が必須。管理者は却下できる(却下は一覧から消え、履歴に残る)', async () => {
    const rig = await makeRig();
    const lic = await issue(rig);
    const noContact = await call(rig, 'license/reset-request', { key: lic.key, productId: PID, reason: '紛失', contact: '' });
    expect(noContact.status).toBe(400);
    expect((await call(rig, 'license/reset-request', { key: lic.key, productId: PID, reason: '紛失', contact: 'me@example.test' })).status).toBe(200);
    const [req] = await rig.service.listResetRequests('pending');
    expect(req).toBeTruthy();
    const r = await rig.handler(new Request(`https://license.test/api/v1/admin/resets/${req!['id']}/reject`, { method: 'POST', headers: { Origin: 'https://license.test' } }));
    expect(r.status).toBe(200);
    expect((await rig.service.listResetRequests('pending')).length).toBe(0);
    expect((await rig.service.listResetRequests('rejected')).length).toBe(1);
    const again = await rig.handler(new Request(`https://license.test/api/v1/admin/resets/${req!['id']}/reject`, { method: 'POST', headers: { Origin: 'https://license.test' } }));
    expect(again.status).toBe(404); // 二重に却下はできない
  });

  it('上限に達したレート制限は、データベースに書き込まない(無料枠の書き込み回数を守る)', async () => {
    const rig = await makeRig();
    for (let i = 0; i < 60; i++) await call(rig, 'license/challenge', { installationId: 'a'.repeat(32), productId: PID }, '198.51.100.99');
    const before = rig.raw.prepare('SELECT COUNT(*) n, SUM(count) c FROM rate_limits').get() as { n: number; c: number };
    const challengesBefore = rig.raw.prepare('SELECT COUNT(*) n FROM challenges').get() as { n: number };
    for (let i = 0; i < 50; i++) expect((await call(rig, 'license/challenge', { installationId: 'a'.repeat(32), productId: PID }, '198.51.100.99')).status).toBe(429);
    const after = rig.raw.prepare('SELECT COUNT(*) n, SUM(count) c FROM rate_limits').get() as { n: number; c: number };
    expect(after).toEqual(before); // 拒否した50回は、カウンターも増やしていない
    expect(rig.raw.prepare('SELECT COUNT(*) n FROM challenges').get()).toEqual(challengesBefore);
  });

  it('認証・解除でレート制限に当たっても、拒否の履歴は同じIPなら10分に1回しか書かない', async () => {
    const rig = await makeRig();
    const d = await FakeDevice.create();
    for (let i = 0; i < 40; i++) await call(rig, 'license/activate', { key: generateLicenseKey(), productId: PID, installationId: d.iid, publicKey: d.publicJwk }, '198.51.100.55');
    const limited = rig.raw.prepare("SELECT COUNT(*) n FROM activation_events WHERE result = 'rate_limited' AND event_type = 'activate'").get() as { n: number };
    expect(limited.n).toBe(1);
    rig.clock.t += 11 * 60_000; // 窓が変わった後に、もう一度上限へ達したら、新たに1回だけ記録される
    for (let i = 0; i < 40; i++) await call(rig, 'license/activate', { key: generateLicenseKey(), productId: PID, installationId: d.iid, publicKey: d.publicJwk }, '198.51.100.55');
    expect((rig.raw.prepare("SELECT COUNT(*) n FROM activation_events WHERE result = 'rate_limited' AND event_type = 'activate'").get() as { n: number }).n).toBe(2);
  });

  it('CSV は全件を出し、日時は日本時間で読める形になる', async () => {
    const rig = await makeRig();
    for (let i = 0; i < 250; i++) await rig.service.issueLicense({ productId: PID, purchaseReference: `ref-${i}` });
    const csv = await rig.service.exportCsv();
    expect(csv.trim().split(/\r?\n/).length).toBe(251); // 見出し + 250件(以前は200件で切れていた)
    expect(csv).toMatch(/\d{4}-\d{2}-\d{2} \d{2}:\d{2} JST/);
  });

  it('管理画面は CSP つきで配信され、キーを含まない', async () => {
    const rig = await makeRig();
    const res = await rig.handler(new Request('https://license.test/admin'));
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Security-Policy')).toContain("default-src 'none'");
    expect(await res.text()).toContain('ライセンス管理');
  });
});

describe('署名トークン', () => {
  it('改ざん・別の鍵・alg差し替えを拒否する', async () => {
    const rig = await makeRig();
    const lic = await issue(rig);
    const d = await FakeDevice.create();
    const r = await activate(rig, lic.key, d);
    const token = r.body['token'] as string;
    const [h, b, s] = token.split('.') as [string, string, string];
    const payload = JSON.parse(atob(b.replace(/-/g, '+').replace(/_/g, '/')));
    payload.exp += 999_999;
    const forged = btoa(JSON.stringify(payload)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    expect(await verifyTokenSignature(`${h}.${forged}.${s}`, rig.verifyKey)).toBeNull();
    expect(await verifyTokenSignature(`${btoa('{"alg":"none","typ":"JWT"}')}.${b}.`, rig.verifyKey)).toBeNull();
    expect(await verifyTokenSignature('garbage', rig.verifyKey)).toBeNull();
    // 別の鍵で署名したもの
    const other = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const p2: TokenPayload = { v: 1, lid: 'x', pid: PID, iid: d.iid, iat: 1, exp: 99999999999, feat: [], jti: 'j' };
    expect(await verifyTokenSignature(await signToken(p2, other.privateKey), rig.verifyKey)).toBeNull();
  });
});


describe('自動発行の入口(所有者の Apps Script から、署名つき)', () => {
  const SECRET = 'test-hook-secret-0123456789abcdef-0123456789';
  async function hookRig(secret: string | null = SECRET) {
    const rig = await makeRig();
    const { createHandler } = await import('../../src/license/server/handler');
    const handler = createHandler({ service: rig.service, adminVerifier: async () => null, ...(secret !== null ? { hookSecret: secret } : {}) });
    return { rig, handler };
  }
  async function sign(secret: string, ts: string, body: string) {
    const { hmacHex } = await import('../../src/license/shared/encoding');
    return hmacHex(secret, `${ts}.${body}`);
  }
  async function post(h: (r: Request) => Promise<Response>, rig: Rig, body: unknown, opts: { secret?: string; tsOffsetSec?: number; badSig?: boolean } = {}) {
    const raw = JSON.stringify(body);
    const ts = String(Math.floor(rig.clock.t / 1000) + (opts.tsOffsetSec ?? 0));
    let sig = await sign(opts.secret ?? SECRET, ts, raw);
    if (opts.badSig) sig = sig.replace(/^./, (c) => (c === '0' ? '1' : '0'));
    const res = await h(new Request('https://lic.example/api/v1/hook/issue', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-SA-Timestamp': ts, 'X-SA-Signature': sig }, body: raw }));
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  }

  it('正しい署名なら発行し、そのキーで認証できる。発行の記録は detail=hook', async () => {
    const { rig, handler } = await hookRig();
    const r = await post(handler, rig, { productId: PID, purchaseReference: 'note-@buyer01', note: '申請 a1' });
    expect(r.status).toBe(201);
    const key = r.body['key'] as string;
    expect(normalizeKey(key)).toBe(key);
    const d = await FakeDevice.create();
    expect((await call(rig, 'license/activate', { key, productId: PID, installationId: d.iid, publicKey: d.publicJwk })).status).toBe(200);
    const ev = rig.raw.prepare("SELECT detail FROM activation_events WHERE event_type = 'admin_issue'").all() as { detail: string }[];
    expect(ev.map((e) => e.detail)).toContain('hook');
  });

  it('同じ購入の参照では、二度と発行しない(409)', async () => {
    const { rig, handler } = await hookRig();
    expect((await post(handler, rig, { productId: PID, purchaseReference: 'note-@buyer02' })).status).toBe(201);
    const again = await post(handler, rig, { productId: PID, purchaseReference: 'note-@buyer02' });
    expect(again.status).toBe(409);
    expect(again.body['key']).toBeUndefined();
  });

  it('署名が違う・時刻が5分以上ずれている・合言葉が違うときは、発行しない(401)', async () => {
    const { rig, handler } = await hookRig();
    expect((await post(handler, rig, { productId: PID, purchaseReference: 'note-@x1' }, { badSig: true })).status).toBe(401);
    expect((await post(handler, rig, { productId: PID, purchaseReference: 'note-@x2' }, { tsOffsetSec: -301 })).status).toBe(401);
    expect((await post(handler, rig, { productId: PID, purchaseReference: 'note-@x3' }, { tsOffsetSec: 301 })).status).toBe(401);
    expect((await post(handler, rig, { productId: PID, purchaseReference: 'note-@x4' }, { secret: 'another-secret-another-secret-another' })).status).toBe(401);
    expect(rig.raw.prepare('SELECT COUNT(*) AS n FROM licenses').get()).toMatchObject({ n: 0 });
  });

  it('合言葉が未設定(または短い)なら、入口は無いもの(404)', async () => {
    for (const s of [null, 'short']) {
      const { rig, handler } = await hookRig(s);
      expect((await post(handler, rig, { productId: PID, purchaseReference: 'note-@y' })).status).toBe(404);
    }
  });

  it('購入の参照の形が不正なら 400。1日30件を超えたら 429', async () => {
    const { rig, handler } = await hookRig();
    expect((await post(handler, rig, { productId: PID, purchaseReference: 'bad ref with spaces' })).status).toBe(400);
    for (let i = 0; i < 30; i++) expect((await post(handler, rig, { productId: PID, purchaseReference: `note-@many${i}` })).status).toBe(201);
    expect((await post(handler, rig, { productId: PID, purchaseReference: 'note-@many30' })).status).toBe(429);
  });
});
