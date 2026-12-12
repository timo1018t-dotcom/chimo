import { createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { createHandler } from '../../src/license/server/handler';
import { FakeDevice, call, makeRig } from './harness';

/**
 * license-automation/apps-script/Code.gs を、Google Apps Script の代わりの部品(シート・メール・通信)で動かして確かめる。
 * 認証サーバーへの要求は、取っておいて、本物のサーバーの処理(createHandler)に渡し、署名が通ることを確かめる。
 */
const SECRET = 'apps-script-test-secret-0123456789abcdef-xyz';
const CODE = readFileSync(resolve('license-automation/apps-script/Code.gs'), 'utf8');

function gas(opts: { serverStatus?: number; serverBody?: unknown } = {}) {
  const rows: unknown[][] = [];
  const mails: { to: string; subject: string; body: string }[] = [];
  const fetches: { url: string; payload: string; headers: Record<string, string> }[] = [];
  const range = (r: number, c: number, nr = 1, nc = 1) => ({
    getValues: () => rows.slice(r - 1, r - 1 + nr).map((row) => Array.from({ length: nc }, (_, i) => row[c - 1 + i] ?? '')),
    setValue: (v: unknown) => {
      rows[r - 1]![c - 1] = v;
    },
  });
  const sheet = {
    appendRow: (v: unknown[]) => void rows.push([...v]),
    setFrozenRows: () => undefined,
    getLastRow: () => rows.length,
    getRange: range,
  };
  const ctx: Record<string, unknown> = {
    SpreadsheetApp: { getActiveSpreadsheet: () => ({ getSheetByName: () => (rows.length ? sheet : null), insertSheet: () => sheet }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k: string) => ({ AUTO_ISSUE_SECRET: SECRET, API_BASE: 'https://lic.example', SELLER_EMAIL: 'seller@example.test', SUPPORT_EMAIL: 'support@example.test' } as Record<string, string>)[k] ?? null }) },
    Session: { getEffectiveUser: () => ({ getEmail: () => 'seller@example.test' }) },
    MailApp: { sendEmail: (m: { to: string; subject: string; body: string }) => void mails.push(m) },
    ScriptApp: { getService: () => ({ getUrl: () => 'https://script.example/exec' }) },
    Utilities: {
      getUuid: () => randomUUID(),
      Charset: { UTF_8: 'utf8' },
      // Apps Script は -128..127 の数の配列を返す(それを再現)
      computeHmacSha256Signature: (msg: string, key: string) => Array.from(createHmac('sha256', key).update(msg, 'utf8').digest()).map((b) => (b > 127 ? b - 256 : b)),
    },
    UrlFetchApp: {
      fetch: (url: string, o: { payload: string; headers: Record<string, string> }) => {
        fetches.push({ url, payload: o.payload, headers: o.headers });
        return { getResponseCode: () => opts.serverStatus ?? 201, getContentText: () => JSON.stringify(opts.serverBody ?? { ok: true, id: 'lic1', key: 'SAM-AAAA-BBBB-CCCC-DDDD', keyHint: 'DDDD' }) };
      },
    },
    LockService: { getScriptLock: () => ({ waitLock: () => undefined, releaseLock: () => undefined }) },
    HtmlService: { createTemplate: () => ({ evaluate: () => ({ setTitle: () => ({ addMetaTag: () => 'page' }) }) }) },
  };
  runInNewContext(CODE, ctx);
  const fn = (name: string) => ctx[name] as (...a: unknown[]) => unknown;
  const submit = (v: Record<string, string>) => fn('onFormSubmit')({ namedValues: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, [x]])) });
  return { rows, mails, fetches, fn, submit };
}

const FORM = (o: Partial<Record<'email' | 'noteId' | 'method' | 'date', string>> = {}) => ({
  メールアドレス: o.email ?? 'buyer@example.test',
  'note のユーザー名(@から始まるID)': o.noteId ?? '@buyer_01',
  購入のしかた: o.method ?? 'note にログインして購入した',
  購入日: o.date ?? '2026-12-11',
});

describe('ライセンス申請の自動化(Apps Script)', () => {
  it('申請 → 販売者へ承認リンク・購入者へ受付 → 承認でキーを発行して購入者へ送る。シートに平文のキーは残さない', () => {
    const g = gas();
    g.submit(FORM());
    expect(g.rows).toHaveLength(2); // 見出し + 申請
    const row = g.rows[1]!;
    expect(row[6]).toBe('承認待ち');
    const seller = g.mails.find((m) => m.to === 'seller@example.test')!;
    expect(seller.subject).toContain('@buyer_01');
    const link = /https:\/\/script\.example\/exec\?a=approve&id=([0-9a-f]{8})&t=([0-9a-f]{64})/.exec(seller.body)!;
    expect(link).toBeTruthy();
    expect(g.mails.some((m) => m.to === 'buyer@example.test' && m.subject.includes('受け付けました'))).toBe(true);

    const msg = g.fn('approve')(link[1], link[2]) as string;
    expect(msg).toContain('発行して、購入者へ送りました');
    const keyMail = g.mails.find((m) => m.subject.includes('ライセンスキーのお知らせ'))!;
    expect(keyMail.to).toBe('buyer@example.test');
    expect(keyMail.body).toContain('SAM-AAAA-BBBB-CCCC-DDDD');
    expect(g.rows[1]![6]).toBe('発行済み');
    expect(JSON.stringify(g.rows)).not.toContain('SAM-AAAA-BBBB-CCCC-DDDD');
    expect(JSON.parse(g.fetches[0]!.payload)).toMatchObject({ productId: 'stock-assist-mobile', purchaseReference: 'note-@buyer_01' });
    // 2回目の承認は何もしない
    expect(g.fn('approve')(link[1], link[2])).toContain('すでに処理済み');
    expect(g.fetches).toHaveLength(1);
  });

  it('リンクのトークンが違えば、承認も見送りもできない', () => {
    const g = gas();
    g.submit(FORM());
    const id = String(g.rows[1]![1]);
    expect(g.fn('approve')(id, 'f'.repeat(64))).toContain('見つかりません');
    expect(g.fn('reject')(id, 'f'.repeat(64))).toContain('見つかりません');
    expect(g.fetches).toHaveLength(0);
  });

  it('同じ note のユーザー名に2回目の申請が来たら「要確認」にする(二重発行しない)', () => {
    const g = gas();
    g.submit(FORM());
    const seller1 = g.mails.find((m) => m.to === 'seller@example.test')!;
    const [, id, t] = /a=approve&id=([0-9a-f]{8})&t=([0-9a-f]{64})/.exec(seller1.body)!;
    g.fn('approve')(id, t);
    g.submit(FORM({ email: 'other@example.test', noteId: 'buyer_01' }));
    expect(g.rows[2]![6]).toBe('要確認');
    expect(String(g.rows[2]![11])).toContain('すでに発行済み');
  });

  it('ゲスト購入は、購入の参照を申請IDで作り、販売者へ確かめ方を案内する', () => {
    const g = gas();
    g.submit(FORM({ method: '会員登録せずに購入した(ゲスト購入)', noteId: '' }));
    const seller = g.mails.find((m) => m.to === 'seller@example.test')!;
    expect(seller.body).toContain('ご購入が完了いたしました');
    const [, id, t] = /a=approve&id=([0-9a-f]{8})&t=([0-9a-f]{64})/.exec(seller.body)!;
    g.fn('approve')(id, t);
    expect(JSON.parse(g.fetches[0]!.payload).purchaseReference).toBe(`note-guest-${id}`);
  });

  it('見送りでは、購入者へ確認のお願いを送り、キーは発行しない', () => {
    const g = gas();
    g.submit(FORM());
    const seller = g.mails.find((m) => m.to === 'seller@example.test')!;
    const [, id, t] = /a=reject&id=([0-9a-f]{8})&t=([0-9a-f]{64})/.exec(seller.body)!;
    expect(g.fn('reject')(id, t)).toContain('見送り');
    expect(g.rows[1]![6]).toBe('見送り');
    expect(g.fetches).toHaveLength(0);
    expect(g.mails.some((m) => m.to === 'buyer@example.test' && m.subject.includes('確認のお願い'))).toBe(true);
  });

  it('サーバーが断った(409)ときは、購入者へ何も送らず「要確認」にする', () => {
    const g = gas({ serverStatus: 409, serverBody: { ok: false, error: 'conflict' } });
    g.submit(FORM());
    const seller = g.mails.find((m) => m.to === 'seller@example.test')!;
    const [, id, t] = /a=approve&id=([0-9a-f]{8})&t=([0-9a-f]{64})/.exec(seller.body)!;
    expect(g.fn('approve')(id, t)).toContain('発行できませんでした');
    expect(g.mails.some((m) => m.subject.includes('ライセンスキー'))).toBe(false);
    expect(g.rows[1]![6]).toBe('要確認');
  });

  it('Apps Script が作る署名を、本物の認証サーバーが受け付け、発行したキーで認証できる', async () => {
    const g = gas();
    g.submit(FORM({ noteId: '@real_buyer' }));
    const seller = g.mails.find((m) => m.to === 'seller@example.test')!;
    const [, id, t] = /a=approve&id=([0-9a-f]{8})&t=([0-9a-f]{64})/.exec(seller.body)!;
    g.fn('approve')(id, t);
    const req = g.fetches[0]!;
    const rig = await makeRig(Number(req.headers['X-SA-Timestamp']) * 1000);
    const handler = createHandler({ service: rig.service, adminVerifier: async () => null, hookSecret: SECRET });
    const res = await handler(new Request('https://lic.example/api/v1/hook/issue', { method: 'POST', headers: { 'Content-Type': 'application/json', ...req.headers }, body: req.payload }));
    expect(res.status).toBe(201);
    const key = ((await res.json()) as { key: string }).key;
    const d = await FakeDevice.create();
    expect((await call(rig, 'license/activate', { key, productId: 'stock-assist-mobile', installationId: d.iid, publicKey: d.publicJwk })).status).toBe(200);
  });

  it('note のユーザー名は、@ の有無・URL・空白を整えて受け付ける。形が違えば空', () => {
    const g = gas();
    const n = g.fn('normalizeNoteId_');
    expect(n('famous_turkey257')).toBe('@famous_turkey257');
    expect(n(' @abc_1 ')).toBe('@abc_1');
    expect(n('https://note.com/abc_1/n/xyz')).toBe('@abc_1');
    expect(n('あいう')).toBe('');
  });
});
