/**
 * データベースの最小インターフェース。Cloudflare D1 と同じ SQL(SQLite)をそのまま使う。
 * 本番は D1、テストは node:sqlite を、それぞれ同じインターフェースの後ろに置く。
 */
export interface Db {
  run(sql: string, ...params: unknown[]): Promise<{ changes: number }>;
  first<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T | null>;
  all<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T[]>;
}

/** Cloudflare D1 の最小の型(@cloudflare/workers-types に依存しないため) */
export interface D1Like {
  prepare(sql: string): {
    bind(...params: unknown[]): {
      run(): Promise<{ meta?: { changes?: number } }>;
      first<T>(): Promise<T | null>;
      all<T>(): Promise<{ results?: T[] }>;
    };
  };
}

export function d1Db(d1: D1Like): Db {
  return {
    async run(sql, ...p) {
      const r = await d1.prepare(sql).bind(...p).run();
      return { changes: r.meta?.changes ?? 0 };
    },
    async first<T>(sql: string, ...p: unknown[]) {
      return (await d1.prepare(sql).bind(...p).first<T>()) ?? null;
    },
    async all<T>(sql: string, ...p: unknown[]) {
      return (await d1.prepare(sql).bind(...p).all<T>()).results ?? [];
    },
  };
}

export const isUniqueViolation = (e: unknown): boolean => e instanceof Error && /UNIQUE|constraint/i.test(e.message);
