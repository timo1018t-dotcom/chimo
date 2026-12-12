import { API_PREFIX, MESSAGES, type ErrorCode } from '../shared/protocol';
import { constantTimeEqual, hmacHex } from '../shared/encoding';
import type { AdminVerifier } from './access';
import { adminPageHtml } from './adminPage';
import type { Ctx, LicenseService } from './service';

export interface HandlerDeps {
  service: LicenseService;
  adminVerifier: AdminVerifier;
  /** クライアントIPを取り出す(本番は CF-Connecting-IP)。 */
  clientIp?: (req: Request) => string;
  /**
   * 自動発行の入口(`/api/v1/hook/issue`)の合言葉。所有者の Apps Script が、承認した申請だけを送る。
   * 32文字未満・未設定なら、入口は無いもの(404)として扱う。
   */
  hookSecret?: string;
}

/** 自動発行の要求の時刻のずれの許容(これより古い・新しい要求は受け付けない。同じ要求の使い回しを防ぐ) */
const HOOK_SKEW_MS = 5 * 60_000;
const HOOK_REF = /^[\w.\-:@]{3,120}$/;

const STATUS: Record<ErrorCode, number> = {
  bad_request: 400,
  invalid_license: 403,
  license_disabled: 403,
  already_registered: 409,
  installation_conflict: 409,
  challenge_invalid: 400,
  signature_invalid: 401,
  not_registered: 404,
  reset_cooldown: 429,
  rate_limited: 429,
  unauthorized: 401,
  not_found: 404,
  conflict: 409,
  internal: 500,
};

const MAX_BODY = 8 * 1024;

// 利用者向けAPIは Cookie も資格情報も使わず、認証は署名とナンスで行う。どのオリジンからでも呼べるようにしてよい。
const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
};
const SECURITY: Record<string, string> = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

const json = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...SECURITY, ...extra } });

const errorBody = (error: ErrorCode) => ({ ok: false as const, error, message: MESSAGES[error] });

async function readJson(req: Request): Promise<Record<string, unknown> | null> {
  const len = Number(req.headers.get('content-length') ?? '0');
  if (len > MAX_BODY) return null;
  const text = await req.text();
  if (text.length > MAX_BODY) return null;
  try {
    const v = JSON.parse(text);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function createHandler(deps: HandlerDeps): (req: Request) => Promise<Response> {
  const { service } = deps;
  const ipOf = deps.clientIp ?? ((r: Request) => r.headers.get('CF-Connecting-IP') ?? 'unknown');

  return async (req) => {
    const url = new URL(req.url);
    const path = url.pathname;
    try {
      // ---------------- 利用者向け API ----------------
      if (path.startsWith(`${API_PREFIX}/license/`)) {
        if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...CORS, ...SECURITY } });
        if (req.method !== 'POST') return json(errorBody('bad_request'), 405, CORS);
        const body = await readJson(req);
        if (!body) return json(errorBody('bad_request'), 400, CORS);
        const ctx: Ctx = { ipHash: await service.hashIp(ipOf(req)) };
        const route = path.slice(`${API_PREFIX}/license/`.length);
        const b = body as never;
        const result =
          route === 'activate'
            ? await service.activate(b, ctx)
            : route === 'challenge'
              ? await service.challenge(b, ctx)
              : route === 'verify'
                ? await service.verify(b, ctx, 'verify')
                : route === 'refresh'
                  ? await service.verify(b, ctx, 'refresh')
                  : route === 'release'
                    ? await service.release(b, ctx)
                    : route === 'reset-request'
                      ? await service.resetRequest(b, ctx)
                      : null;
        if (result === null) return json(errorBody('not_found'), 404, CORS);
        if (!result.ok) return json(errorBody(result.error), STATUS[result.error], CORS);
        return json(result, 200, CORS);
      }

      // ---------------- 自動発行の入口(所有者の Apps Script から。署名つき) ----------------
      // 申請を所有者が承認したときだけ呼ばれる。合言葉の HMAC と時刻で守り、同じ購入の参照では二度と発行しない。
      if (path === `${API_PREFIX}/hook/issue`) {
        const secret = deps.hookSecret ?? '';
        if (secret.length < 32) return json(errorBody('not_found'), 404);
        if (req.method !== 'POST') return json(errorBody('bad_request'), 405);
        const len = Number(req.headers.get('content-length') ?? '0');
        if (len > MAX_BODY) return json(errorBody('bad_request'), 400);
        const raw = await req.text();
        if (raw.length > MAX_BODY) return json(errorBody('bad_request'), 400);
        const ts = req.headers.get('X-SA-Timestamp') ?? '';
        const sig = (req.headers.get('X-SA-Signature') ?? '').toLowerCase();
        const t = Number(ts);
        if (!/^\d{10}$/.test(ts) || !Number.isFinite(t) || Math.abs(service.now() - t * 1000) > HOOK_SKEW_MS) return json(errorBody('unauthorized'), 401);
        if (!/^[0-9a-f]{64}$/.test(sig) || !constantTimeEqual(await hmacHex(secret, `${ts}.${raw}`), sig)) return json(errorBody('unauthorized'), 401);
        let body: Record<string, unknown>;
        try {
          const v = JSON.parse(raw) as unknown;
          if (!v || typeof v !== 'object' || Array.isArray(v)) return json(errorBody('bad_request'), 400);
          body = v as Record<string, unknown>;
        } catch {
          return json(errorBody('bad_request'), 400);
        }
        const productId = body['productId'];
        const ref = body['purchaseReference'];
        const note = body['note'];
        if (typeof productId !== 'string' || productId.length > 64 || typeof ref !== 'string' || !HOOK_REF.test(ref)) return json(errorBody('bad_request'), 400);
        const r = await service.hookIssue({ productId, purchaseReference: ref, ...(typeof note === 'string' ? { note: note.slice(0, 300) } : {}) });
        if (!r.ok) return json(errorBody(r.error), STATUS[r.error]);
        return json(r, 201); // 平文のキーは、この応答だけ(Apps Script が購入者へメールで送る)
      }

      // ---------------- 管理者向け(画面と API) ----------------
      if (path === '/admin' || path === '/admin/' || path.startsWith(`${API_PREFIX}/admin/`)) {
        const admin = await deps.adminVerifier(req);
        if (!admin) return json(errorBody('unauthorized'), 401);
        if (path === '/admin' || path === '/admin/') {
          return new Response(adminPageHtml(), {
            headers: {
              'Content-Type': 'text/html; charset=utf-8',
              'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
              ...SECURITY,
            },
          });
        }
        // 管理者の変更操作(POST)は、同じオリジンのページからのものだけ受け付ける(CSRF 対策)。
        // Access の Cookie はブラウザが自動で付けるため、他のサイトから送らせる攻撃を防ぐ必要がある。
        if (req.method === 'POST') {
          const origin = req.headers.get('Origin');
          const site = req.headers.get('Sec-Fetch-Site');
          const sameOrigin = origin !== null ? origin === url.origin : site === 'same-origin' || site === 'none';
          if (!sameOrigin) return json(errorBody('unauthorized'), 403);
        }
        const rest = path.slice(`${API_PREFIX}/admin/`.length).split('/').filter(Boolean);
        return await adminRoute(req, url, rest, admin.email);
      }
      return json(errorBody('not_found'), 404);
    } catch (e) {
      console.error('license handler error', e instanceof Error ? e.message : e);
      return json(errorBody('internal'), 500);
    }
  };

  async function adminRoute(req: Request, url: URL, rest: string[], admin: string): Promise<Response> {
    const [a, b, c] = rest;
    // 変更系は POST のみ(GET で状態を変えない)
    const post = req.method === 'POST';
    if (a === 'licenses' && !b) {
      if (req.method === 'GET') {
        const q = url.searchParams;
        return json({ ok: true, licenses: await service.listLicenses({ ...(q.get('q') ? { q: q.get('q')! } : {}), ...(q.get('status') ? { status: q.get('status')! } : {}), ...(q.get('product') ? { productId: q.get('product')! } : {}), limit: Number(q.get('limit') ?? 50), offset: Number(q.get('offset') ?? 0) }) });
      }
      if (post) {
        const body = await readJson(req);
        if (!body || typeof body['productId'] !== 'string') return json(errorBody('bad_request'), 400);
        const r = await service.issueLicense({
          productId: body['productId'],
          ...(typeof body['salesChannel'] === 'string' ? { salesChannel: body['salesChannel'].slice(0, 40) } : {}),
          ...(typeof body['purchaseReference'] === 'string' && body['purchaseReference'] ? { purchaseReference: body['purchaseReference'].slice(0, 120) } : {}),
          ...(typeof body['note'] === 'string' ? { note: body['note'].slice(0, 300) } : {}),
          ...(typeof body['distributionId'] === 'string' ? { distributionId: body['distributionId'].slice(0, 60) } : {}),
          admin,
        });
        if (!r.ok) return json(errorBody(r.error), STATUS[r.error]);
        return json(r, 201); // 平文のキーが見られるのはこの応答だけ
      }
    }
    if (a === 'licenses' && b === 'export.csv' && req.method === 'GET') {
      return new Response(await service.exportCsv(), { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="licenses.csv"', ...SECURITY } });
    }
    if (a === 'licenses' && b && !c && req.method === 'GET') {
      const d = await service.getLicense(b);
      return d ? json({ ok: true, ...d }) : json(errorBody('not_found'), 404);
    }
    if (a === 'licenses' && b && c && post) {
      if (c === 'revoke' || c === 'restore' || c === 'suspend' || c === 'refund') {
        const r = await service.setStatus(b, c, admin);
        return r.ok ? json(r) : json(errorBody(r.error), STATUS[r.error]);
      }
      if (c === 'reset') {
        const r = await service.adminReset(b, admin);
        return r.ok ? json(r) : json(errorBody(r.error), STATUS[r.error]);
      }
      if (c === 'reissue') {
        const r = await service.reissueLicense(b, admin);
        return r.ok ? json(r) : json(errorBody(r.error), STATUS[r.error]);
      }
    }
    if (a === 'events' && req.method === 'GET') {
      const q = url.searchParams;
      return json({ ok: true, events: await service.listEvents({ suspicious: q.get('suspicious') === '1', ...(q.get('license') ? { licenseId: q.get('license')! } : {}), limit: Number(q.get('limit') ?? 100) }) });
    }
    if (a === 'resets' && b && c === 'reject' && post) {
      const r = await service.rejectReset(b, admin);
      return r.ok ? json(r) : json(errorBody(r.error), STATUS[r.error]);
    }
    if (a === 'resets' && req.method === 'GET') return json({ ok: true, requests: await service.listResetRequests(url.searchParams.get('status') ?? 'pending') });
    if (a === 'stats' && req.method === 'GET') return json({ ok: true, stats: await service.stats() });
    return json(errorBody('not_found'), 404);
  }
}
