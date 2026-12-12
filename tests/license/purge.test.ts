import { describe, expect, it } from 'vitest';
import { FakeDevice, call, makeRig } from './harness';

const PID = 'stock-assist-mobile';
const DAY = 86_400_000;
const count = (rig: Awaited<ReturnType<typeof makeRig>>, sql: string) => Number((rig.raw.prepare(sql).get() as { c: number }).c);

describe('保存期間(180日)を過ぎた記録の削除', () => {
  it('古い認証ログと、対応済みの申請の連絡先だけを消し、管理の履歴・ライセンス・登録・購入記録は残す', async () => {
    const rig = await makeRig();
    const lic = await rig.service.issueLicense({ productId: PID, purchaseReference: 'TEST-PURGE', admin: 'admin@example.test' });
    if (!lic.ok) throw new Error('issue failed');
    const d = await FakeDevice.create();
    const a = await call(rig, 'license/activate', { key: lic.key, productId: PID, installationId: d.iid, publicKey: d.publicJwk });
    expect(a.status).toBe(200);

    // 申請(対応済みと、対応待ち)を直接入れる
    const t0 = rig.clock.t;
    rig.raw.prepare("INSERT INTO reset_requests (id, license_id, requested_at, status, reason, contact) VALUES ('r-done', ?, ?, 'approved', '紛失', 'a@example.test')").run(lic.id, t0);
    rig.raw.prepare("INSERT INTO reset_requests (id, license_id, requested_at, status, reason, contact) VALUES ('r-wait', ?, ?, 'pending', '故障', 'b@example.test')").run(lic.id, t0);

    // 179日後: まだ何も消えない
    rig.clock.t = t0 + 179 * DAY;
    const early = await rig.service.purgeExpired();
    expect(early).toEqual({ events: 0, resets: 0 });
    expect(count(rig, "SELECT COUNT(*) AS c FROM activation_events WHERE event_type = 'activate'")).toBe(1);

    // 181日後: 認証ログ(activate)は消え、admin_issue は残る。対応済みの申請の連絡先は空になり、対応待ちは残る
    rig.clock.t = t0 + 181 * DAY;
    const r = await rig.service.purgeExpired();
    expect(r.events).toBeGreaterThanOrEqual(1);
    expect(r.resets).toBe(1);
    expect(count(rig, "SELECT COUNT(*) AS c FROM activation_events WHERE event_type = 'activate'")).toBe(0);
    expect(count(rig, "SELECT COUNT(*) AS c FROM activation_events WHERE event_type = 'admin_issue'")).toBe(1);
    const done = rig.raw.prepare("SELECT reason, contact FROM reset_requests WHERE id = 'r-done'").get() as { reason: string | null; contact: string | null };
    expect(done).toEqual({ reason: null, contact: null });
    const wait = rig.raw.prepare("SELECT reason, contact FROM reset_requests WHERE id = 'r-wait'").get() as { reason: string; contact: string };
    expect(wait.contact).toBe('b@example.test');

    // ライセンス・登録・購入記録は残る
    expect(count(rig, 'SELECT COUNT(*) AS c FROM licenses')).toBe(1);
    expect(count(rig, "SELECT COUNT(*) AS c FROM installations WHERE status = 'active'")).toBe(1);
    expect(count(rig, 'SELECT COUNT(*) AS c FROM purchase_records')).toBe(1);

    // 2回目は何も消さない(冪等)
    expect(await rig.service.purgeExpired()).toEqual({ events: 0, resets: 0 });
  });
});
