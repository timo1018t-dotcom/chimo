// マスターキー(所有者用。1つのキーで、有効なすべての製品が使える)。2026-12-12
import { describe, expect, it } from 'vitest';
import { MASTER_PRODUCT_ID } from '../../src/license/server/service';
import { verifyTokenSignature } from '../../src/license/shared/token';
import { FakeDevice, call, makeRig, type Rig } from './harness';

const MJ = 'stock-assist-mobile';
const CK = 'stock-assist-chiikawa';

async function rigWithMaster(): Promise<Rig> {
  const rig = await makeRig();
  await rig.service.createProduct({ id: CK, name: 'ちいかわマーケット版', features: ['assist', 'demo'], currentVersion: '1.0.0' });
  await rig.service.createProduct({ id: MASTER_PRODUCT_ID, name: 'マスターキー', features: [], maxInstallations: 5 });
  return rig;
}
async function issue(rig: Rig, productId: string) {
  const r = await rig.service.issueLicense({ productId });
  if (!r.ok) throw new Error('issue failed');
  return r;
}
const activate = (rig: Rig, key: string, d: FakeDevice, productId: string) => call(rig, 'license/activate', { key, productId, installationId: d.iid, publicKey: d.publicJwk });
async function verify(rig: Rig, d: FakeDevice, productId: string) {
  const ch = await call(rig, 'license/challenge', { installationId: d.iid, productId });
  const nonce = ch.body['nonce'] as string;
  return call(rig, 'license/verify', { installationId: d.iid, productId, nonce, signature: await d.sign(nonce, productId) });
}

describe('マスターキー', () => {
  it('1つのキーで、Mellojoy 版とちいかわマーケット版の両方で認証できる。トークンには使う側の製品IDと機能が入る', async () => {
    const rig = await rigWithMaster();
    const lic = await issue(rig, MASTER_PRODUCT_ID);
    const a = await FakeDevice.create();
    const b = await FakeDevice.create();
    const ra = await activate(rig, lic.key, a, MJ);
    const rb = await activate(rig, lic.key, b, CK);
    expect(ra.status).toBe(200);
    expect(rb.status).toBe(200);
    expect(await verifyTokenSignature(ra.body['token'], rig.verifyKey)).toMatchObject({ pid: MJ, lid: lic.id, feat: ['assist', 'demo'] });
    expect(await verifyTokenSignature(rb.body['token'], rig.verifyKey)).toMatchObject({ pid: CK, lid: lic.id });
    // 継続認証も、それぞれの製品IDで通る
    expect((await verify(rig, a, MJ)).status).toBe(200);
    expect((await verify(rig, b, CK)).status).toBe(200);
    // マスターキーは、どの有効な製品でも使えるので、登録したときと違う製品IDの継続認証も通る(ふつうのキーは通らない。下のテスト)
    expect((await verify(rig, a, CK)).status).toBe(200);
  });

  it('登録できる環境の数は、マスターの製品の数(ここでは5)まで', async () => {
    const rig = await rigWithMaster();
    const lic = await issue(rig, MASTER_PRODUCT_ID);
    for (let i = 0; i < 5; i++) expect((await activate(rig, lic.key, await FakeDevice.create(), i % 2 ? MJ : CK)).status).toBe(200);
    expect((await activate(rig, lic.key, await FakeDevice.create(), MJ)).body['error']).toBe('already_registered');
  });

  it('マスターの製品を無効にすると、マスターキーは使えない(ふつうのキーは影響なし)', async () => {
    const rig = await rigWithMaster();
    const master = await issue(rig, MASTER_PRODUCT_ID);
    const normal = await issue(rig, MJ);
    const d = await FakeDevice.create();
    expect((await activate(rig, master.key, d, MJ)).status).toBe(200);
    rig.raw.prepare("UPDATE products SET status = 'inactive' WHERE id = ?").run(MASTER_PRODUCT_ID);
    expect((await verify(rig, d, MJ)).body['error']).toBe('invalid_license');
    expect((await activate(rig, master.key, await FakeDevice.create(), CK)).body['error']).toBe('invalid_license');
    expect((await activate(rig, normal.key, await FakeDevice.create(), MJ)).status).toBe(200);
  });

  it('使う側の製品が無効なら、マスターキーでも使えない。マスターの製品IDそのものでは認証できない', async () => {
    const rig = await rigWithMaster();
    const lic = await issue(rig, MASTER_PRODUCT_ID);
    rig.raw.prepare("UPDATE products SET status = 'inactive' WHERE id = ?").run(CK);
    expect((await activate(rig, lic.key, await FakeDevice.create(), CK)).body['error']).toBe('invalid_license');
    expect((await activate(rig, lic.key, await FakeDevice.create(), MASTER_PRODUCT_ID)).body['error']).toBe('invalid_license');
  });

  it('ふつうのキーは、これまでどおり自分の製品だけ(Mellojoy 版のキーで、ちいかわマーケット版は使えない)', async () => {
    const rig = await rigWithMaster();
    const lic = await issue(rig, MJ);
    expect((await activate(rig, lic.key, await FakeDevice.create(), CK)).body['error']).toBe('invalid_license');
  });

  it('自動発行の入口(hook)からは、マスターキーを発行できない', async () => {
    const rig = await rigWithMaster();
    expect(await rig.service.hookIssue({ productId: MASTER_PRODUCT_ID, purchaseReference: 'n123456789' })).toMatchObject({ ok: false });
  });
});
