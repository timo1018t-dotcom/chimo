// テスト用: D1 互換の薄い入れ物(Node 標準の SQLite)と、偽の fetch。実際の migrations の SQL をそのまま流す。
import { createRequire } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import type { BankPost, D1Database, D1PreparedStatement, Deps, Env, ProductConfig } from '../src/types.ts';
import { approvalHash } from '../src/bank.ts';
import { mulberry32 } from '../src/text.ts';

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite');
const here = dirname(fileURLToPath(import.meta.url));

class Stmt implements D1PreparedStatement {
  private params: unknown[] = [];
  constructor(private db: any, private sql: string) {}
  bind(...v: unknown[]) { this.params = v; return this; }
  async first<T>() { return (this.db.prepare(this.sql).get(...this.params) as T) ?? null; }
  async all<T>() { return { results: this.db.prepare(this.sql).all(...this.params) as T[], success: true }; }
  async run() { const r = this.db.prepare(this.sql).run(...this.params); return { success: true, meta: { changes: Number(r.changes) } }; }
}

export function makeDb(): D1Database & { raw: any } {
  const db = new DatabaseSync(':memory:');
  for (const f of readdirSync(join(here, '..', 'migrations')).filter((n) => n.endsWith('.sql')).sort()) db.exec(readFileSync(join(here, '..', 'migrations', f), 'utf8'));
  return { prepare: (q: string) => new Stmt(db, q), raw: db };
}

export interface FetchCall { url: string; method: string; body: string }
export function makeFetch(handler: (c: FetchCall) => { status?: number; body: unknown } | Promise<{ status?: number; body: unknown }>) {
  const calls: FetchCall[] = [];
  const f = (async (input: any, init?: any) => {
    const c: FetchCall = { url: String(input), method: init?.method ?? 'GET', body: String(init?.body ?? '') };
    calls.push(c);
    const r = await handler(c);
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { fetch: f, calls };
}

export function makeDeps(f: typeof fetch, seed = 1): Deps & { sleeps: number[] } {
  const sleeps: number[] = [];
  return { fetch: f, sleep: async (ms) => { sleeps.push(ms); }, rng: mulberry32(seed), sleeps };
}

export const noNetwork = makeFetch(() => { throw new Error('ネットワークに出てはいけない'); });

/** テスト用の製品。文面は承認済みにして返す。 */
export async function makeProduct(texts: { id?: string; angle?: string; platforms?: ('threads' | 'x')[]; text: string; approve?: boolean; availability?: BankPost['availability'] }[], over: Partial<ProductConfig> = {}): Promise<ProductConfig> {
  const bank: BankPost[] = [];
  let i = 0;
  for (const t of texts) {
    const p: BankPost = { id: t.id ?? `t${i}`, angle: t.angle ?? `a${i}`, platforms: t.platforms ?? ['threads', 'x'], text: t.text };
    if (t.availability) p.availability = t.availability;
    if (t.approve !== false) p.approvedHash = await approvalHash(p);
    bank.push(p); i++;
  }
  const pol = { postsPerDay: 1, windows: [{ startHour: 11, endHour: 13 }, { startHour: 19, endHour: 22 }], minIntervalHours: 4 };
  return { id: 'test-product', name: 'テスト製品', link: 'https://note.com/example/n/n0000', price: '2,980円(税込)', allowedLinkHosts: ['note.com'], adLabel: '【PR】', cooldownDays: 14, platforms: { threads: pol, x: pol }, bank, ...over };
}

/** 文面ごとに、ほとんど重ならない仮名の列(類似の連投を避ける仕組みに、テスト用の文面が引っかからないようにする)。 */
const NOISE_KANA = "あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわをん";
export const noiseFor = (n: number): string => { const r = mulberry32(n * 7919 + 13); return Array.from({ length: 38 }, () => NOISE_KANA[Math.floor(r() * NOISE_KANA.length)]).join(""); };
export const GOOD = (n: number) => `テスト用の安全な文面その${n}です。販売開始までのカウントダウンを表示します。${noiseFor(n)}\n※非公式ツールです。購入の成功は保証しません。\n{link}`;

export function baseEnv(over: Partial<Env> = {}): Env & { DB: ReturnType<typeof makeDb> } {
  return { DB: makeDb(), DRY_RUN: 'true', PLATFORMS: 'threads', ...over } as any;
}

export const jst = (iso: string) => new Date(iso + '+09:00'); // 例: jst('2026-12-04T12:00:00')
