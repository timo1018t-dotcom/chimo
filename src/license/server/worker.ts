import { importPrivateJwk } from '../shared/token';
import { cloudflareAccessVerifier } from './access';
import { d1Db, type D1Like } from './db';
import { createHandler } from './handler';
import { LicenseService } from './service';

/** Cloudflare Workers の入口。設定値はすべて環境変数・シークレットから読み込む(コードに秘密を書かない)。 */
export interface Env {
  DB: D1Like;
  /** 署名用の秘密鍵(JWK の JSON 文字列)。wrangler secret で登録する */
  SIGNING_KEY_JWK: string;
  /** ライセンスキー・IP のハッシュ化に使う長いランダム文字列。wrangler secret で登録する */
  PEPPER: string;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  /** 自動発行の入口の合言葉(32文字以上)。wrangler secret で登録する。未登録なら入口は無効 */
  AUTO_ISSUE_SECRET?: string;
}

let cached: { handler: (r: Request) => Promise<Response>; sig: string } | null = null;

async function build(env: Env) {
  const sig = `${env.SIGNING_KEY_JWK.length}:${env.PEPPER.length}:${env.AUTO_ISSUE_SECRET?.length ?? 0}`;
  if (cached && cached.sig === sig) return cached.handler;
  const signingKey = await importPrivateJwk(JSON.parse(env.SIGNING_KEY_JWK) as JsonWebKey);
  const service = new LicenseService(d1Db(env.DB), { signingKey, pepper: env.PEPPER });
  const cfg: { teamDomain?: string; aud?: string } = {};
  if (env.ACCESS_TEAM_DOMAIN) cfg.teamDomain = env.ACCESS_TEAM_DOMAIN;
  if (env.ACCESS_AUD) cfg.aud = env.ACCESS_AUD;
  const handler = createHandler({ service, adminVerifier: cloudflareAccessVerifier(cfg), ...(env.AUTO_ISSUE_SECRET ? { hookSecret: env.AUTO_ISSUE_SECRET } : {}) });
  cached = { handler, sig };
  return handler;
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    if (!env.SIGNING_KEY_JWK || !env.PEPPER) return new Response('server is not configured', { status: 500 });
    return (await build(env))(req);
  },
  /** 毎日1回(wrangler.toml の cron)、保存期間を過ぎた記録を削除する。失敗しても購入者向けの機能には影響しない。 */
  async scheduled(_event: unknown, env: Env): Promise<void> {
    if (!env.PEPPER) return;
    const service = new LicenseService(d1Db(env.DB), { signingKey: await importPrivateJwk(JSON.parse(env.SIGNING_KEY_JWK) as JsonWebKey), pepper: env.PEPPER });
    const r = await service.purgeExpired();
    console.log(`purge: events=${r.events} resets=${r.resets}`);
  },
};
