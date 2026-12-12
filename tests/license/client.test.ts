import { describe, expect, it } from 'vitest';
import { createKeyStore } from '../../src/license/client/keystore';
import { createKv } from '../../src/mobile/storage/kv';
import { signToken, type TokenPayload } from '../../src/license/shared/token';
import { makeRig, type Rig } from './harness';
import { makeDevice } from './clientHarness';

const PID = 'stock-assist-mobile';
const HOUR = 3_600_000;

async function setup() {
  const rig = await makeRig();
  const lic = await rig.service.issueLicense({ productId: PID, purchaseReference: 'note-1' });
  if (!lic.ok) throw new Error();
  return { rig, lic };
}
const sentRoutes = (d: { net: { sent: { url: string }[] } }) => d.net.sent.map((s) => s.url.split('/').pop());

describe('クライアント: 初回認証', () => {
  it('認証に成功すると利用可能になる。保存されるのはトークンとインストールIDだけ(秘密鍵・平文キーは無い)', async () => {
    const { rig, lic } = await setup();
    const d = makeDevice(rig);
    expect((await d.client.status()).state).toBe('unlicensed');
    const r = await d.client.activate(lic.key.toLowerCase());
    expect(r.ok).toBe(true);
    const st = await d.client.status();
    expect(st).toMatchObject({ state: 'licensed', keyHint: lic.keyHint, features: ['assist', 'demo'] });
    expect(await d.client.isAllowed()).toBe(true);
    const stored = JSON.stringify(await d.kv.get('license', null));
    expect(stored).not.toContain(lic.key);
    expect(stored).not.toContain('"d"'); // 秘密鍵の成分(JWK の d)が含まれない
  });

  it('サーバーに送るのは必要最小限の項目だけ(Cookie・個人情報・購入操作の内容は送らない)', async () => {
    const { rig, lic } = await setup();
    const d = makeDevice(rig);
    await d.client.activate(lic.key);
    await d.client.refresh();
    const allowed = new Set(['key', 'productId', 'installationId', 'publicKey', 'nonce', 'signature']);
    for (const s of d.net.sent) for (const k of Object.keys(s.body)) expect(allowed.has(k), k).toBe(true);
    const wire = JSON.stringify(d.net.sent);
    expect(wire).not.toMatch(/cookie|password|card|token/i);
  });

  it('形式の違うキーは通信せずに拒否する', async () => {
    const { rig } = await setup();
    const d = makeDevice(rig);
    const r = await d.client.activate('hello');
    expect(r.ok).toBe(false);
    expect(d.net.sent.length).toBe(0);
  });

  it('別の端末環境で同じキー → 拒否(案内の文言つき)・利用できない', async () => {
    const { rig, lic } = await setup();
    const a = makeDevice(rig);
    const b = makeDevice(rig, { ip: '198.51.100.9' });
    expect((await a.client.activate(lic.key)).ok).toBe(true);
    const r = await b.client.activate(lic.key);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toBe('already_registered');
      expect(r.message).toContain('既に別の端末環境で登録されています');
    }
    expect(await b.client.isAllowed()).toBe(false);
    expect(await a.client.isAllowed()).toBe(true);
  });

  it('販売ファイルだけをコピーしても、認証していなければ使えない', async () => {
    const { rig } = await setup();
    const fresh = makeDevice(rig);
    expect(await fresh.client.isAllowed()).toBe(false);
  });

  it('サーバー応答を偽造されても(別の鍵で署名したトークン)受け付けない', async () => {
    const { rig, lic } = await setup();
    const d = makeDevice(rig);
    const evil = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const original = d.client['c'].transport.post.bind(d.client['c'].transport);
    d.client['c'].transport.post = async (url, body) => {
      const r = await original(url, body);
      if (url.endsWith('/activate') && r.body['ok']) {
        const iid = (body as { installationId: string }).installationId;
        const p: TokenPayload = { v: 1, lid: 'x', pid: PID, iid, iat: 1, exp: 9_999_999_999, feat: ['assist'], jti: 'j' };
        return { status: 200, body: { ...r.body, token: await signToken(p, evil.privateKey) } };
      }
      return r;
    };
    const r = await d.client.activate(lic.key);
    expect(r.ok).toBe(false);
    expect(await d.client.isAllowed()).toBe(false);
  });

  it('保存されたトークンを書き換えると無効になる', async () => {
    const { rig, lic } = await setup();
    const d = makeDevice(rig);
    await d.client.activate(lic.key);
    const s = (await d.kv.get<any>('license', null))!;
    const [h, b, sig] = s.token.split('.');
    const p = JSON.parse(atob(b.replace(/-/g, '+').replace(/_/g, '/')));
    p.exp += 10_000_000;
    s.token = `${h}.${btoa(JSON.stringify(p)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}.${sig}`;
    await d.kv.set('license', s);
    const d2 = makeDevice(rig, { kv: d.kv });
    expect((await d2.client.status()).state).toBe('unlicensed');
  });

  it('別の製品用のトークンは受け付けない', async () => {
    const { rig, lic } = await setup();
    const d = makeDevice(rig);
    await d.client.activate(lic.key);
    const other = makeDevice(rig, { kv: d.kv, productId: 'another-product' });
    expect((await other.client.status()).state).toBe('unlicensed');
  });
});

describe('クライアント: 継続認証と通信障害の猶予', () => {
  async function licensed() {
    const { rig, lic } = await setup();
    const d = makeDevice(rig);
    await d.client.activate(lic.key);
    return { rig, lic, d };
  }

  it('発行から6時間たつまでは更新しない。たったら1回だけ通信して更新する', async () => {
    const { rig, d } = await licensed();
    d.net.sent.length = 0;
    expect(await d.client.needsRefresh()).toBe(false);
    expect(await d.client.refreshIfNeeded()).toBeNull();
    expect(d.net.sent.length).toBe(0);
    rig.clock.t += 7 * HOUR;
    expect(await d.client.needsRefresh()).toBe(true);
    const r = await d.client.refreshIfNeeded();
    expect(r?.ok).toBe(true);
    expect(sentRoutes(d)).toEqual(['challenge', 'refresh']);
    expect(await d.client.needsRefresh()).toBe(false);
  });

  it('同時に更新を呼んでも通信は1回分', async () => {
    const { rig, d } = await licensed();
    rig.clock.t += 7 * HOUR;
    d.net.sent.length = 0;
    await Promise.all([d.client.refresh(), d.client.refresh(), d.client.refresh()]);
    expect(sentRoutes(d)).toEqual(['challenge', 'refresh']);
  });

  it('通信できないときは、直近の正常認証から24時間まで使える(猶予)。過ぎたら止まり、通信が戻れば更新できる', async () => {
    const { rig, d } = await licensed();
    d.net.down = true;
    rig.clock.t += 10 * HOUR;
    const r = await d.client.refresh();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe('network');
    expect(await d.client.isAllowed()).toBe(true); // 猶予の範囲
    rig.clock.t += 15 * HOUR; // 合計25時間
    const st = await d.client.status();
    expect(st.state).toBe('expired');
    expect(await d.client.isAllowed()).toBe(false);
    d.net.down = false;
    expect((await d.client.refresh()).ok).toBe(true);
    expect(await d.client.isAllowed()).toBe(true);
  });

  it('無効化されたことが確認できたら、猶予は適用せず、すぐ利用停止になる', async () => {
    const { rig, lic, d } = await licensed();
    await rig.service.setStatus(lic.id, 'revoke', 'admin');
    expect(await d.client.isAllowed()).toBe(true); // まだ通信していないので手元では有効(最大24時間の遅れ)
    const r = await d.client.refresh();
    expect(r.ok).toBe(false);
    expect((await d.client.status()).state).toBe('disabled');
    expect(await d.client.isAllowed()).toBe(false);
    d.net.down = true; // 通信できなくても、無効の確認済みなので使えない
    expect(await d.client.isAllowed()).toBe(false);
  });

  it('一時停止されて無効になった端末は、利用再開(restore)後に、再認証なしで自動で復帰する', async () => {
    const { rig, lic, d } = await licensed();
    await rig.service.setStatus(lic.id, 'suspend', 'admin');
    await d.client.refresh();
    expect((await d.client.status()).state).toBe('disabled');
    // 停止中は10分おきにしか確認しない(サーバーへ無駄に通信しない)
    expect(await d.client.needsRefresh()).toBe(false);
    await rig.service.setStatus(lic.id, 'restore', 'admin');
    rig.clock.t += 11 * 60_000;
    expect(await d.client.needsRefresh()).toBe(true);
    expect((await d.client.refreshIfNeeded())?.ok).toBe(true);
    expect((await d.client.status()).state).toBe('licensed');
    expect(await d.client.isAllowed()).toBe(true);
  });

  it('停止中に「認証する」を押し直して、再開後に同じキーで認証しても、拒否されず復帰する', async () => {
    const { rig, lic, d } = await licensed();
    await rig.service.setStatus(lic.id, 'suspend', 'admin');
    await d.client.refresh();
    expect((await d.client.activate(lic.key)).ok).toBe(false); // 停止中は拒否(同じ環境のまま)
    await rig.service.setStatus(lic.id, 'restore', 'admin');
    const r = await d.client.activate(lic.key); // 新しい環境にならないので already_registered にならない
    expect(r.ok).toBe(true);
    expect(rig.raw.prepare("SELECT COUNT(*) n FROM installations WHERE status='active'").get()).toEqual({ n: 1 });
  });

  it('管理者が登録を解除した旧端末は、更新時に利用停止になる', async () => {
    const { rig, lic, d } = await licensed();
    await rig.service.adminReset(lic.id, 'admin');
    await d.client.refresh();
    expect((await d.client.status()).state).toBe('disabled');
  });

  it('端末の時計を過去に戻して有効期間を延ばそうとすると、利用停止になる', async () => {
    const { rig, d } = await licensed();
    rig.clock.t += 10 * HOUR;
    await d.client.refresh();
    rig.clock.t -= 9 * HOUR; // 時計を戻す
    expect((await d.client.status()).state).toBe('expired');
  });

  it('鍵が消えた(状態だけ残った)場合は、更新できず再認証が必要', async () => {
    const { rig, d } = await licensed();
    await d.keyStore.clear();
    rig.clock.t += 7 * HOUR;
    const r = await d.client.refresh();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe('not_registered');
  });
});

describe('クライアント: 機種変更', () => {
  it('旧端末から登録解除 → 新端末で認証できる。旧端末は利用できなくなる', async () => {
    const { rig, lic } = await setup();
    const oldPhone = makeDevice(rig);
    await oldPhone.client.activate(lic.key);
    expect((await oldPhone.client.release()).ok).toBe(true);
    expect(await oldPhone.client.isAllowed()).toBe(false);
    const newPhone = makeDevice(rig, { ip: '198.51.100.77' });
    expect((await newPhone.client.activate(lic.key)).ok).toBe(true);
    expect(await newPhone.client.isAllowed()).toBe(true);
  });

  it('30日以内の2回目の自主解除は拒否される', async () => {
    const { rig, lic } = await setup();
    const a = makeDevice(rig);
    await a.client.activate(lic.key);
    await a.client.release();
    const b = makeDevice(rig);
    await b.client.activate(lic.key);
    const r = await b.client.release();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe('reset_cooldown');
    expect(await b.client.isAllowed()).toBe(true); // 失敗しても利用は続けられる
  });

  it('端末を紛失した場合の申請(旧端末の署名なし)', async () => {
    const { rig, lic } = await setup();
    const a = makeDevice(rig);
    await a.client.activate(lic.key);
    const lost = makeDevice(rig);
    expect((await lost.client.requestReset(lic.key, '端末を紛失しました', 'me@example.test')).ok).toBe(true);
    expect((await rig.service.listResetRequests()).length).toBe(1);
  });
});

describe('鍵の保管(非抽出鍵・代替方式)と、複製への耐性の限界', () => {
  it('非抽出鍵は、JavaScript から秘密鍵を取り出せない', async () => {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
    await expect(crypto.subtle.exportKey('jwk', pair.privateKey)).rejects.toThrow();
    expect(pair.privateKey.extractable).toBe(false);
    // 公開鍵は取り出せる(サーバーに登録するため)
    expect((await crypto.subtle.exportKey('jwk', pair.publicKey)).kty).toBe('EC');
  });

  it('IndexedDB が無い環境では、GM ストレージに鍵(JWK)を保存する代替方式を使う', async () => {
    const mem = createKv({});
    const gmLike = { ...mem, kind: 'GM.*' as const }; // GM ストレージを模した永続ストレージ
    const ks = createKeyStore(gmLike, undefined);
    const k = await ks.create();
    expect(k.kind).toBe('jwk-in-storage');
    expect((await ks.load())?.kind).toBe('jwk-in-storage');
    expect(k.publicJwk).not.toHaveProperty('d');
  });

  it('保存先が無ければメモリにだけ保持する(再起動で消える=再認証が必要)', async () => {
    const ks = createKeyStore(createKv({}), undefined);
    expect((await ks.create()).kind).toBe('memory');
  });

  it('【限界】代替方式(抽出可能な鍵)の保存内容を丸ごと複製すると、同一環境として2台で認証できてしまう', async () => {
    const { rig, lic } = await setup();
    const mem = createKv({});
    const persistent = { ...mem, kind: 'GM.*' as const };
    const a = makeDevice(rig, { kv: persistent });
    // 抽出可能な鍵を使う代替方式で動かす
    a.client['c'].keyStore = createKeyStore(persistent, undefined);
    await a.client.activate(lic.key);
    // 保存内容(状態+鍵)を別の端末へコピー
    const copy = createKv({});
    for (const k of ['license', 'install-key-jwk']) await copy.set(k, await persistent.get(k, null));
    const b = makeDevice(rig, { kv: { ...copy, kind: 'GM.*' as const }, ip: '198.51.100.88' });
    b.client['c'].keyStore = createKeyStore({ ...copy, kind: 'GM.*' as const }, undefined);
    expect(await b.client.isAllowed()).toBe(true); // 複製が通ってしまう = 既知の限界(docs に明記)
    expect((await b.client.refresh()).ok).toBe(true);
  });
});
