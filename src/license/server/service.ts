import { constantTimeEqual, hmacHex, randomHex, b64urlDecode } from '../shared/encoding';
import { generateLicenseKey, keyHint, normalizeKey } from '../shared/keyformat';
import {
  signingInput,
  type ActivateRequest,
  type ChallengeRequest,
  type ChallengeResponse,
  type ErrorCode,
  type ProofRequest,
  type ResetRequestBody,
  type TokenResponse,
} from '../shared/protocol';
import { signToken, type TokenPayload } from '../shared/token';
import { isUniqueViolation, type Db } from './db';

export type LicenseStatus = 'unused' | 'active' | 'suspended' | 'revoked' | 'refunded';

/**
 * マスターキーの製品ID(所有者用。2026-12-12)。この製品で発行したキーは、有効なすべての製品(Mellojoy 版・ちいかわマーケット版など)で使える。
 * トークンには、使う側の製品IDが入る(スクリプトは自分の製品IDのトークンだけを受け付けるため)。機能は使う側の製品のもの。
 * この製品の行が無い・無効(inactive)なら、マスターキーは使えない(止めたいときは、行を inactive にする)。
 * 自動発行の入口(hook)からは発行できない。登録できる環境の数は、この製品の max_installations(スクリプトごと・端末ごとに1つ)。
 */
export const MASTER_PRODUCT_ID = 'master-all';

export interface LicenseRow {
  id: string;
  product_id: string;
  key_hash: string;
  key_hint: string;
  status: LicenseStatus;
  max_installations: number;
  purchase_reference: string | null;
  distribution_id: string | null;
  note: string | null;
  issued_at: number;
  revoked_at: number | null;
}
export interface InstallationRow {
  id: string;
  license_id: string;
  installation_id: string;
  public_key: string;
  slot: number;
  activated_at: number;
  last_verified_at: number | null;
  released_at: number | null;
  status: 'active' | 'released';
}
export interface ProductRow {
  id: string;
  name: string;
  status: 'active' | 'inactive';
  current_version: string | null;
  max_installations: number;
  features: string;
}

export type Fail = { ok: false; error: ErrorCode };
export type Res<T> = ({ ok: true } & T) | Fail;
const fail = (error: ErrorCode): Fail => ({ ok: false, error });

export interface ServiceConfig {
  signingKey: CryptoKey;
  /** ライセンスキー・IP のハッシュ化に使う秘密の値(環境のシークレット) */
  pepper: string;
  now?: () => number;
  /** トークンの有効期間(秒)。既定24時間 = 「通信できなくても最大24時間の猶予」 */
  tokenTtlSec?: number;
  challengeTtlSec?: number;
  resetCooldownDays?: number;
}

export interface Ctx {
  /** ハッシュ化したクライアントIP(生のIPは扱わない) */
  ipHash: string;
}

const ECDSA = { name: 'ECDSA', hash: 'SHA-256' } as const;
const HEX32 = /^[0-9a-f]{32}$/;
const HEX_NONCE = /^[0-9a-f]{32}$/;
const DAY = 86_400_000;

/**
 * 所有者の検証用のライセンスか(購入の参照が OWNER- または TEST- で始まる)。
 * 購入の参照は、管理画面・発行スクリプトでしか付けられない(利用者は変えられない)。登録解除の回数の制限をしない。
 */
export function isOwnerLicense(l: Pick<LicenseRow, 'purchase_reference'>): boolean {
  return /^(OWNER|TEST)-/i.test(l.purchase_reference ?? '');
}

/** レート制限(固定窓)。上限は利用者の通常操作では届かない値にしている。 */
export const LIMITS = {
  activateIp: { limit: 12, windowSec: 600 },
  activateKey: { limit: 8, windowSec: 600 },
  challengeIp: { limit: 60, windowSec: 60 },
  verifyIp: { limit: 60, windowSec: 60 },
  resetIp: { limit: 5, windowSec: 3600 },
  /** 自動発行は1日30件まで(所有者が承認したものだけが来る前提。合言葉が漏れたときの被害を抑える) */
  hookIssueDay: { limit: 30, windowSec: 86_400 },
} as const;

export class LicenseService {
  readonly now: () => number;
  private ttl: number;
  private chTtl: number;
  private cooldown: number;

  constructor(
    readonly db: Db,
    private cfg: ServiceConfig,
  ) {
    this.now = cfg.now ?? Date.now;
    this.ttl = cfg.tokenTtlSec ?? 86_400;
    this.chTtl = cfg.challengeTtlSec ?? 120;
    this.cooldown = cfg.resetCooldownDays ?? 30;
  }

  // ------------------------------------------------------------------ 共通
  keyHash(normalizedKey: string): Promise<string> {
    return hmacHex(this.cfg.pepper, `key|${normalizedKey}`);
  }
  hashIp(ip: string): Promise<string> {
    return hmacHex(this.cfg.pepper, `ip|${ip}`);
  }

  /** 固定窓のレート制限。超えていれば true。 */
  private async limited(key: string, rule: { limit: number; windowSec: number }): Promise<boolean> {
    const w = rule.windowSec * 1000;
    const start = Math.floor(this.now() / w) * w;
    // 先に読む。上限に達していたら書き込まない(攻撃されても D1 の「書き込み回数」の無料枠を消費しない設計)
    const row = await this.db.first<{ count: number }>('SELECT count FROM rate_limits WHERE k = ? AND window_start = ?', key, start);
    if ((row?.count ?? 0) >= rule.limit) return true;
    await this.db.run(
      'INSERT INTO rate_limits (k, window_start, count) VALUES (?, ?, 1) ON CONFLICT (k, window_start) DO UPDATE SET count = count + 1',
      key,
      start,
    );
    if (Math.random() < 0.01) await this.cleanup(); // 古いデータを時々掃除(書き込み回数を増やしすぎない)
    return false;
  }

  async cleanup(): Promise<void> {
    const t = this.now();
    await this.db.run('DELETE FROM rate_limits WHERE window_start < ?', t - DAY);
    await this.db.run('DELETE FROM challenges WHERE expires_at < ?', t);
  }

  /**
   * 保存期間(既定180日)を過ぎた記録を消す(プライバシーポリシーの約束を守るための定期処理)。毎日1回、cron から呼ぶ。
   * - 認証ログ(activation_events)を削除する。ただし、管理者の操作の記録(admin_*)は、購入者の情報を含まず、管理の履歴として必要なので残す。
   * - 機種変更の申請のうち、対応済みのものの「状況」と「連絡先」を空にする(行そのものは、対応の記録として残す)。
   * - 古いレート制限・期限切れのチャレンジも消す。
   * 販売の記録(purchase_records)・ライセンス・登録(installations)は、購入者のサポートに必要なため、ここでは消さない。
   */
  async purgeExpired(retentionDays = 180): Promise<{ events: number; resets: number }> {
    const cutoff = this.now() - retentionDays * DAY;
    const events = await this.db.run("DELETE FROM activation_events WHERE created_at < ? AND event_type NOT LIKE 'admin\\_%' ESCAPE '\\'", cutoff);
    const resets = await this.db.run("UPDATE reset_requests SET reason = NULL, contact = NULL WHERE requested_at < ? AND status != 'pending' AND (reason IS NOT NULL OR contact IS NOT NULL)", cutoff);
    await this.cleanup();
    return { events: events.changes, resets: resets.changes };
  }

  /**
   * イベントを記録する。失敗が短時間に続く場合(同じIPから10分で5回以上)は「不正の疑い」に印を付ける。
   * IP が変わったことだけでは印を付けない(管理者が確認する材料にとどめる)。
   */
  private async event(
    type: string,
    result: string,
    ctx: Ctx,
    o: { licenseId?: string | null; installationId?: string | null; suspicious?: boolean; detail?: string } = {},
  ): Promise<void> {
    // レート制限で拒否した要求は、同じIP・同じ種類なら10分に1回だけ記録する(読み取りで判定し、書き込みを増やさない)。
    // 攻撃で大量の拒否が起きても、履歴の書き込みで無料枠を消費させないため。
    if (result === 'rate_limited') {
      const seen = await this.db.first<{ n: number }>("SELECT 1 AS n FROM activation_events WHERE ip_hash = ? AND event_type = ? AND result = 'rate_limited' AND created_at > ? LIMIT 1", ctx.ipHash, type, this.now() - 600_000);
      if (seen) return;
    }
    let suspicious = o.suspicious ?? false;
    if (result !== 'ok' && !suspicious) {
      const r = await this.db.first<{ n: number }>(
        "SELECT COUNT(*) AS n FROM activation_events WHERE ip_hash = ? AND result != 'ok' AND created_at > ?",
        ctx.ipHash,
        this.now() - 600_000,
      );
      if ((r?.n ?? 0) >= 4) suspicious = true; // 今回が5回目
    }
    await this.db.run(
      'INSERT INTO activation_events (license_id, installation_id, event_type, result, suspicious, ip_hash, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      o.licenseId ?? null,
      o.installationId ?? null,
      type,
      result,
      suspicious ? 1 : 0,
      ctx.ipHash,
      o.detail ?? null,
      this.now(),
    );
  }

  private async product(id: string): Promise<ProductRow | null> {
    return this.db.first<ProductRow>("SELECT * FROM products WHERE id = ? AND status = 'active'", id);
  }

  /**
   * このライセンスで、製品 pid を使ってよいか。よければ、その製品の行を返す。
   * ふつうのキーは、自分の製品だけ。マスターキーは、マスターの製品が有効なら、有効なすべての製品(マスター自身は除く)。
   */
  private async productFor(license: LicenseRow, pid: string): Promise<ProductRow | null> {
    if (license.product_id === pid) return pid === MASTER_PRODUCT_ID ? null : this.product(pid);
    if (license.product_id !== MASTER_PRODUCT_ID || pid === MASTER_PRODUCT_ID) return null;
    if (!(await this.product(MASTER_PRODUCT_ID))) return null;
    return this.product(pid);
  }

  private async issueToken(license: LicenseRow, product: ProductRow, installationId: string): Promise<TokenResponse> {
    const iat = Math.floor(this.now() / 1000);
    const payload: TokenPayload = {
      v: 1,
      lid: license.id,
      pid: product.id,
      iid: installationId,
      iat,
      exp: iat + this.ttl,
      feat: JSON.parse(product.features) as string[],
      jti: randomHex(16),
    };
    return {
      ok: true,
      token: await signToken(payload, this.cfg.signingKey),
      serverTime: iat,
      expiresAt: payload.exp,
      features: payload.feat,
      licenseId: license.id,
      keyHint: license.key_hint,
    };
  }

  private async validPublicKey(jwk: unknown): Promise<JsonWebKey | null> {
    if (!jwk || typeof jwk !== 'object') return null;
    const j = jwk as JsonWebKey;
    if (j.kty !== 'EC' || j.crv !== 'P-256' || typeof j.x !== 'string' || typeof j.y !== 'string') return null;
    const min: JsonWebKey = { kty: 'EC', crv: 'P-256', x: j.x, y: j.y };
    try {
      await crypto.subtle.importKey('jwk', min, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
      return min;
    } catch {
      return null;
    }
  }

  // ------------------------------------------------------------------ 初回認証
  async activate(req: ActivateRequest, ctx: Ctx): Promise<Res<Omit<TokenResponse, 'ok'>>> {
    if (await this.limited(`act:ip:${ctx.ipHash}`, LIMITS.activateIp)) {
      await this.event('activate', 'rate_limited', ctx);
      return fail('rate_limited');
    }
    const key = typeof req?.key === 'string' ? normalizeKey(req.key) : null;
    const iid = typeof req?.installationId === 'string' ? req.installationId : '';
    const pid = typeof req?.productId === 'string' ? req.productId : '';
    const pub = await this.validPublicKey(req?.publicKey);
    if (!HEX32.test(iid) || !pid || pid.length > 64 || !pub) return fail('bad_request');
    if (!key) {
      await this.event('activate', 'invalid_key', ctx, { installationId: iid, detail: 'format' });
      return fail('invalid_license');
    }
    const hash = await this.keyHash(key);
    if (await this.limited(`act:key:${hash}`, LIMITS.activateKey)) {
      await this.event('activate', 'rate_limited', ctx, { installationId: iid, suspicious: true, detail: 'key' });
      return fail('rate_limited');
    }

    const license = await this.db.first<LicenseRow>('SELECT * FROM licenses WHERE key_hash = ?', hash);
    const product = license ? await this.productFor(license, pid) : null;
    if (!license || !product) {
      await this.event('activate', 'invalid_key', ctx, { installationId: iid });
      return fail('invalid_license');
    }
    if (license.status === 'suspended' || license.status === 'revoked' || license.status === 'refunded') {
      await this.event('activate', 'license_disabled', ctx, { licenseId: license.id, installationId: iid, suspicious: true, detail: license.status });
      return fail('license_disabled');
    }

    const pubJson = JSON.stringify(pub);
    const actives = () => this.db.all<InstallationRow>("SELECT * FROM installations WHERE license_id = ? AND status = 'active'", license.id);
    const findSame = (rows: InstallationRow[]) => rows.find((r) => r.installation_id === iid && r.public_key === pubJson);

    let rows = await actives();
    const again = async (row: InstallationRow) => {
      // 同じ環境からの再認証(再インストールなどで状態が消えていない場合)
      await this.db.run('UPDATE installations SET last_verified_at = ? WHERE id = ?', this.now(), row.id);
      await this.event('activate', 'ok', ctx, { licenseId: license.id, installationId: iid, detail: 'again' });
      return this.issueToken(license, product, iid);
    };
    const hit = findSame(rows);
    if (hit) return again(hit);

    if (rows.length < license.max_installations) {
      // 空いているスロットへ登録する。同時に複数台が来ても、DB の一意制約で上限を超えない。
      const now = this.now();
      let inserted = false;
      for (let slot = 0; slot < license.max_installations && !inserted; slot++) {
        try {
          const r = await this.db.run(
            "INSERT OR IGNORE INTO installations (id, license_id, installation_id, public_key, slot, activated_at, last_verified_at, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'active')",
            randomHex(16),
            license.id,
            iid,
            pubJson,
            slot,
            now,
            now,
          );
          inserted = r.changes === 1;
        } catch (e) {
          if (!isUniqueViolation(e)) throw e;
        }
      }
      if (inserted) {
        const u = await this.db.run("UPDATE licenses SET status = 'active' WHERE id = ? AND status IN ('unused','active')", license.id);
        if (u.changes === 0) {
          // 登録の最中に停止・無効化された → 登録を取り消す
          await this.db.run("DELETE FROM installations WHERE license_id = ? AND installation_id = ? AND status = 'active'", license.id, iid);
          await this.event('activate', 'license_disabled', ctx, { licenseId: license.id, installationId: iid, suspicious: true });
          return fail('license_disabled');
        }
        await this.event('activate', 'ok', ctx, { licenseId: license.id, installationId: iid });
        return this.issueToken({ ...license, status: 'active' }, product, iid);
      }
      // 入れられなかった: 直前に他の登録が先に成功したか、同じインストールIDが他で使われている
      rows = await actives();
      const raced = findSame(rows);
      if (raced) return again(raced);
      if (rows.length < license.max_installations) {
        await this.event('activate', 'installation_conflict', ctx, { licenseId: license.id, installationId: iid, suspicious: true });
        return fail('installation_conflict');
      }
    }

    await this.event('activate', 'already_registered', ctx, {
      licenseId: license.id,
      installationId: iid,
      suspicious: true,
      detail: `registered=${rows[0]?.installation_id.slice(0, 8) ?? '-'}`,
    });
    return fail('already_registered');
  }

  // ------------------------------------------------------------------ チャレンジ
  async challenge(req: ChallengeRequest, ctx: Ctx): Promise<Res<Omit<ChallengeResponse, 'ok'>>> {
    const iid = typeof req?.installationId === 'string' ? req.installationId : '';
    if (!HEX32.test(iid)) return fail('bad_request');
    if (await this.limited(`ch:ip:${ctx.ipHash}`, LIMITS.challengeIp)) return fail('rate_limited');
    // 書き込み回数を抑えるため、制限は IP 単位の1つだけ(無料枠の範囲に収めるための設計。docs/INFRA_COST_REPORT.md)
    const nonce = randomHex(16);
    const expiresAt = this.now() + this.chTtl * 1000;
    await this.db.run('INSERT INTO challenges (nonce, installation_id, expires_at) VALUES (?, ?, ?)', nonce, iid, expiresAt);
    return { ok: true, nonce, expiresAt };
  }

  /** チャレンジへの署名を検証し、有効なライセンスと登録を返す(verify / refresh / release で共通) */
  private async authenticate(
    req: ProofRequest,
    ctx: Ctx,
    type: string,
  ): Promise<Res<{ license: LicenseRow; installation: InstallationRow; product: ProductRow }>> {
    const iid = typeof req?.installationId === 'string' ? req.installationId : '';
    const nonce = typeof req?.nonce === 'string' ? req.nonce : '';
    const pid = typeof req?.productId === 'string' ? req.productId : '';
    const sigText = typeof req?.signature === 'string' ? req.signature : '';
    if (!HEX32.test(iid) || !HEX_NONCE.test(nonce) || !pid || pid.length > 64 || sigText.length < 80 || sigText.length > 120) return fail('bad_request');
    // verify / refresh は「チャレンジ発行」が制限されているので、ここでは制限しない(DB 書き込みを減らす)。
    // 解除(release)だけは慎重に扱うため、IP 単位で制限する。
    if (type === 'release' && (await this.limited(`ver:ip:${ctx.ipHash}`, LIMITS.verifyIp))) {
      await this.event(type, 'rate_limited', ctx, { installationId: iid });
      return fail('rate_limited');
    }

    // ナンスは1回しか使えない(リプレイ攻撃対策)。署名の成否にかかわらず、使った時点で消す。
    const used = await this.db.run('DELETE FROM challenges WHERE nonce = ? AND installation_id = ? AND expires_at >= ?', nonce, iid, this.now());
    if (used.changes !== 1) {
      await this.event(type, 'challenge_invalid', ctx, { installationId: iid });
      return fail('challenge_invalid');
    }
    const installation = await this.db.first<InstallationRow>("SELECT * FROM installations WHERE installation_id = ? AND status = 'active'", iid);
    if (!installation) {
      await this.event(type, 'not_registered', ctx, { installationId: iid });
      return fail('not_registered');
    }
    const license = await this.db.first<LicenseRow>('SELECT * FROM licenses WHERE id = ?', installation.license_id);
    const product = license ? await this.productFor(license, pid) : null;
    if (!license || !product) {
      await this.event(type, 'invalid_license', ctx, { installationId: iid });
      return fail('invalid_license');
    }
    if (license.status === 'suspended' || license.status === 'revoked' || license.status === 'refunded') {
      await this.event(type, 'license_disabled', ctx, { licenseId: license.id, installationId: iid, suspicious: true, detail: license.status });
      return fail('license_disabled');
    }
    let valid = false;
    try {
      const pub = await crypto.subtle.importKey('jwk', JSON.parse(installation.public_key) as JsonWebKey, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
      valid = await crypto.subtle.verify(ECDSA, pub, b64urlDecode(sigText) as BufferSource, new TextEncoder().encode(signingInput(nonce, iid, pid)));
    } catch {
      valid = false;
    }
    if (!valid) {
      await this.event(type, 'signature_invalid', ctx, { licenseId: license.id, installationId: iid, suspicious: true });
      return fail('signature_invalid');
    }
    return { ok: true, license, installation, product };
  }

  /** 継続認証(verify)。refresh も同じ処理(トークンを新しくする)。 */
  async verify(req: ProofRequest, ctx: Ctx, type: 'verify' | 'refresh' = 'verify'): Promise<Res<Omit<TokenResponse, 'ok'>>> {
    const a = await this.authenticate(req, ctx, type);
    if (!a.ok) return a;
    // 成功した更新はイベントに記録しない(最終認証日時の更新だけ。D1 の書き込み回数を抑えるため)
    await this.db.run('UPDATE installations SET last_verified_at = ? WHERE id = ?', this.now(), a.installation.id);
    return this.issueToken(a.license, a.product, a.installation.installation_id);
  }

  // ------------------------------------------------------------------ 登録解除(機種変更)
  /**
   * 利用者が自分で行う登録解除。登録済みの環境の秘密鍵で署名できること(= 今の端末の持ち主であること)が条件。
   * ライセンスキーだけを知っている第三者は実行できない。30日に1回まで。
   */
  async release(req: ProofRequest, ctx: Ctx): Promise<Res<{ releasedAt: number }>> {
    const a = await this.authenticate(req, ctx, 'release');
    if (!a.ok) return a;
    const since = this.now() - this.cooldown * DAY;
    // 所有者の検証用のキー(購入の参照が OWNER- / TEST- で始まる。参照は管理者だけが付けられる)は、回数の制限をしない(テストのため)
    const owner = isOwnerLicense(a.license);
    const recent = owner ? null : await this.db.first<{ n: number }>("SELECT COUNT(*) AS n FROM reset_requests WHERE license_id = ? AND status = 'self' AND requested_at > ?", a.license.id, since);
    if ((recent?.n ?? 0) > 0) {
      await this.event('release', 'reset_cooldown', ctx, { licenseId: a.license.id, installationId: a.installation.installation_id });
      return fail('reset_cooldown');
    }
    const now = this.now();
    await this.releaseInstallations(a.license.id, now);
    await this.db.run("INSERT INTO reset_requests (id, license_id, requested_at, approved_at, status, reason) VALUES (?, ?, ?, ?, 'self', 'self-service')", randomHex(8), a.license.id, now, now);
    const many = await this.db.first<{ n: number }>("SELECT COUNT(*) AS n FROM reset_requests WHERE license_id = ? AND status = 'self' AND requested_at > ?", a.license.id, now - 90 * DAY);
    await this.event('release', 'ok', ctx, { licenseId: a.license.id, installationId: a.installation.installation_id, suspicious: !owner && (many?.n ?? 0) >= 2, detail: owner ? 'self-owner' : 'self' });
    return { ok: true, releasedAt: now };
  }

  /** 端末を紛失した等、旧端末で操作できない場合の申請。管理者が確認して解除する。 */
  async resetRequest(req: ResetRequestBody, ctx: Ctx): Promise<Res<unknown>> {
    if (await this.limited(`rst:ip:${ctx.ipHash}`, LIMITS.resetIp)) return fail('rate_limited');
    const key = typeof req?.key === 'string' ? normalizeKey(req.key) : null;
    const reason = typeof req?.reason === 'string' ? req.reason.trim().slice(0, 500) : '';
    const contact = typeof req?.contact === 'string' ? req.contact.trim().slice(0, 200) : '';
    // 連絡先が無いと管理者が返信できないため必須にする(メールアドレスや note のユーザー名など、返信を受け取れるもの)
    if (!key || !reason || contact.length < 3) return fail('bad_request');
    const license = await this.db.first<LicenseRow>('SELECT * FROM licenses WHERE key_hash = ?', await this.keyHash(key));
    // キーの有無を応答で区別しない(推測に使わせない)
    if (license) {
      const pending = await this.db.first<{ n: number }>("SELECT COUNT(*) AS n FROM reset_requests WHERE license_id = ? AND status = 'pending'", license.id);
      if ((pending?.n ?? 0) === 0) {
        await this.db.run("INSERT INTO reset_requests (id, license_id, requested_at, status, reason, contact) VALUES (?, ?, ?, 'pending', ?, ?)", randomHex(8), license.id, this.now(), reason, contact);
      }
      await this.event('reset_request', 'ok', ctx, { licenseId: license.id });
    } else {
      await this.event('reset_request', 'invalid_key', ctx);
    }
    return { ok: true };
  }

  private async releaseInstallations(licenseId: string, now: number): Promise<void> {
    await this.db.run("UPDATE installations SET status = 'released', released_at = ? WHERE license_id = ? AND status = 'active'", now, licenseId);
    await this.db.run("UPDATE licenses SET status = 'unused' WHERE id = ? AND status = 'active'", licenseId);
  }

  // ------------------------------------------------------------------ 管理者向け
  async createProduct(p: { id: string; name: string; maxInstallations?: number; features?: string[]; currentVersion?: string }): Promise<void> {
    await this.db.run(
      'INSERT INTO products (id, name, status, current_version, max_installations, features, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      p.id,
      p.name,
      'active',
      p.currentVersion ?? null,
      p.maxInstallations ?? 1,
      JSON.stringify(p.features ?? []),
      this.now(),
    );
  }

  /**
   * ライセンスを発行する。平文のキーはこの戻り値でしか見られない(保存するのはハッシュだけ)。
   * 同じ購入(販売チャネル + 購入参照)で二重に発行しようとすると失敗する。
   */
  async issueLicense(o: { productId: string; salesChannel?: string; purchaseReference?: string; note?: string; distributionId?: string; admin?: string }): Promise<Res<{ id: string; key: string; keyHint: string }>> {
    const product = await this.product(o.productId);
    if (!product) return fail('not_found');
    const now = this.now();
    const id = randomHex(8);
    const channel = o.salesChannel ?? 'note';
    if (o.purchaseReference) {
      try {
        await this.db.run('INSERT INTO purchase_records (id, sales_channel, purchase_reference, product_id, license_id, purchase_status, created_at) VALUES (?, ?, ?, ?, NULL, ?, ?)', randomHex(8), channel, o.purchaseReference, o.productId, 'paid', now);
      } catch (e) {
        if (isUniqueViolation(e)) return fail('conflict');
        throw e;
      }
    }
    for (let attempt = 0; attempt < 5; attempt++) {
      const key = generateLicenseKey();
      try {
        await this.db.run(
          "INSERT INTO licenses (id, product_id, key_hash, key_hint, status, max_installations, purchase_reference, distribution_id, note, issued_at) VALUES (?, ?, ?, ?, 'unused', ?, ?, ?, ?, ?)",
          id,
          o.productId,
          await this.keyHash(key),
          keyHint(key),
          product.max_installations,
          o.purchaseReference ?? null,
          o.distributionId ?? null,
          o.note ?? null,
          now,
        );
        if (o.purchaseReference) await this.db.run('UPDATE purchase_records SET license_id = ? WHERE sales_channel = ? AND purchase_reference = ?', id, channel, o.purchaseReference);
        await this.db.run('INSERT INTO activation_events (license_id, event_type, result, suspicious, detail, created_at) VALUES (?, ?, ?, 0, ?, ?)', id, 'admin_issue', 'ok', (o.admin ?? 'unknown').slice(0, 120), now);
        return { ok: true, id, key, keyHint: keyHint(key) };
      } catch (e) {
        if (!isUniqueViolation(e)) throw e; // キーの衝突(ほぼ起きない)は引き直す
      }
    }
    return fail('internal');
  }

  /**
   * 自動発行(所有者の Apps Script が、承認した申請について呼ぶ)。1日の上限つき。
   * 同じ購入の参照では二度と発行しない(conflict を返す)。発行の記録は detail=hook で残す。
   */
  async hookIssue(o: { productId: string; purchaseReference: string; note?: string }): Promise<Res<{ id: string; key: string; keyHint: string }>> {
    // マスターキーは、自動発行の入口からは発行しない(所有者が管理画面・コマンドで発行する)
    if (o.productId === MASTER_PRODUCT_ID) return fail('not_found');
    if (await this.limited('hook:issue', LIMITS.hookIssueDay)) return fail('rate_limited');
    return this.issueLicense({ productId: o.productId, salesChannel: 'note', purchaseReference: o.purchaseReference, ...(o.note ? { note: o.note } : {}), admin: 'hook' });
  }

  /** 再発行: 新しいキーに差し替え、古いキーと登録を無効にする(購入者が復旧できなくなったとき用) */
  async reissueLicense(licenseId: string, admin = 'unknown'): Promise<Res<{ key: string; keyHint: string }>> {
    const lic = await this.db.first<LicenseRow>('SELECT * FROM licenses WHERE id = ?', licenseId);
    if (!lic) return fail('not_found');
    if (lic.status === 'revoked' || lic.status === 'refunded') return fail('license_disabled');
    for (let attempt = 0; attempt < 5; attempt++) {
      const key = generateLicenseKey();
      try {
        await this.db.run('UPDATE licenses SET key_hash = ?, key_hint = ? WHERE id = ?', await this.keyHash(key), keyHint(key), licenseId);
        await this.releaseInstallations(licenseId, this.now());
        await this.db.run("UPDATE licenses SET status = 'unused' WHERE id = ? AND status = 'active'", licenseId);
        await this.db.run('INSERT INTO activation_events (license_id, event_type, result, suspicious, detail, created_at) VALUES (?, ?, ?, 0, ?, ?)', licenseId, 'admin_reissue', 'ok', admin.slice(0, 120), this.now());
        return { ok: true, key, keyHint: keyHint(key) };
      } catch (e) {
        if (!isUniqueViolation(e)) throw e;
      }
    }
    return fail('internal');
  }

  async setStatus(licenseId: string, action: 'revoke' | 'suspend' | 'restore' | 'refund', admin: string): Promise<Res<{ status: LicenseStatus }>> {
    const lic = await this.db.first<LicenseRow>('SELECT * FROM licenses WHERE id = ?', licenseId);
    if (!lic) return fail('not_found');
    const now = this.now();
    let status: LicenseStatus;
    if (action === 'restore') {
      if (lic.status === 'refunded') return fail('conflict'); // 返金済みは再開しない(再発行で対応)
      const hasActive = await this.db.first<{ n: number }>("SELECT COUNT(*) AS n FROM installations WHERE license_id = ? AND status = 'active'", licenseId);
      status = (hasActive?.n ?? 0) > 0 ? 'active' : 'unused';
    } else status = action === 'revoke' ? 'revoked' : action === 'suspend' ? 'suspended' : 'refunded';
    await this.db.run('UPDATE licenses SET status = ?, revoked_at = ? WHERE id = ?', status, status === 'revoked' || status === 'refunded' ? now : null, licenseId);
    if (action === 'refund') await this.db.run("UPDATE purchase_records SET purchase_status = 'refunded' WHERE license_id = ?", licenseId);
    await this.db.run('INSERT INTO activation_events (license_id, event_type, result, suspicious, detail, created_at) VALUES (?, ?, ?, 0, ?, ?)', licenseId, `admin_${action}`, 'ok', admin.slice(0, 120), now);
    return { ok: true, status };
  }

  /** 管理者による登録解除(機種変更・端末紛失の対応)。保留中の申請があれば承認済みにする。 */
  async adminReset(licenseId: string, admin: string): Promise<Res<unknown>> {
    const lic = await this.db.first<LicenseRow>('SELECT * FROM licenses WHERE id = ?', licenseId);
    if (!lic) return fail('not_found');
    const now = this.now();
    await this.releaseInstallations(licenseId, now);
    await this.db.run("UPDATE reset_requests SET status = 'approved', approved_at = ? WHERE license_id = ? AND status = 'pending'", now, licenseId);
    await this.db.run('INSERT INTO activation_events (license_id, event_type, result, suspicious, detail, created_at) VALUES (?, ?, ?, 0, ?, ?)', licenseId, 'admin_reset', 'ok', admin.slice(0, 120), now);
    return { ok: true };
  }

  /** 機種変更・端末紛失の申請を却下する(管理者が確認して、解除しないと判断した場合) */
  async rejectReset(requestId: string, admin: string): Promise<Res<unknown>> {
    const r = await this.db.run("UPDATE reset_requests SET status = 'rejected', approved_at = ? WHERE id = ? AND status = 'pending'", this.now(), requestId);
    if (r.changes === 0) return fail('not_found');
    await this.db.run('INSERT INTO activation_events (license_id, event_type, result, suspicious, detail, created_at) SELECT license_id, ?, ?, 0, ?, ? FROM reset_requests WHERE id = ?', 'admin_reset_reject', 'ok', admin.slice(0, 120), this.now(), requestId);
    return { ok: true };
  }

  async listLicenses(o: { q?: string; status?: string; productId?: string; limit?: number; offset?: number; max?: number } = {}): Promise<Record<string, unknown>[]> {
    const where: string[] = [];
    const params: unknown[] = [];
    if (o.status) (where.push('l.status = ?'), params.push(o.status));
    if (o.productId) (where.push('l.product_id = ?'), params.push(o.productId));
    if (o.q) {
      where.push('(l.id = ? OR l.key_hint = ? OR l.purchase_reference LIKE ? OR l.note LIKE ? OR l.distribution_id = ?)');
      const like = `%${o.q.replace(/[%_]/g, '')}%`;
      params.push(o.q, o.q.toUpperCase(), like, like, o.q);
    }
    return this.db.all(
      `SELECT l.id, l.product_id, l.key_hint, l.status, l.max_installations, l.purchase_reference, l.distribution_id, l.note, l.issued_at, l.revoked_at,
        (SELECT COUNT(*) FROM installations i WHERE i.license_id = l.id AND i.status = 'active') AS active_installations,
        (SELECT MAX(last_verified_at) FROM installations i WHERE i.license_id = l.id) AS last_verified_at
       FROM licenses l ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY l.issued_at DESC LIMIT ? OFFSET ?`,
      ...params,
      Math.min(o.limit ?? 50, o.max ?? 200),
      o.offset ?? 0,
    );
  }

  async getLicense(id: string): Promise<Record<string, unknown> | null> {
    const lic = await this.db.first<LicenseRow>('SELECT id, product_id, key_hint, status, max_installations, purchase_reference, distribution_id, note, issued_at, revoked_at FROM licenses WHERE id = ?', id);
    if (!lic) return null;
    return {
      license: lic,
      installations: await this.db.all('SELECT id, installation_id, slot, activated_at, last_verified_at, released_at, status FROM installations WHERE license_id = ? ORDER BY activated_at DESC', id),
      events: await this.db.all('SELECT id, event_type, result, suspicious, installation_id, detail, created_at FROM activation_events WHERE license_id = ? ORDER BY id DESC LIMIT 100', id),
      resetRequests: await this.db.all('SELECT id, requested_at, approved_at, status, reason, contact FROM reset_requests WHERE license_id = ? ORDER BY requested_at DESC', id),
      purchases: await this.db.all('SELECT sales_channel, purchase_reference, purchase_status, created_at FROM purchase_records WHERE license_id = ?', id),
    };
  }

  async listEvents(o: { suspicious?: boolean; licenseId?: string; limit?: number } = {}): Promise<Record<string, unknown>[]> {
    const where: string[] = [];
    const params: unknown[] = [];
    if (o.suspicious) where.push('suspicious = 1');
    if (o.licenseId) (where.push('license_id = ?'), params.push(o.licenseId));
    return this.db.all(
      `SELECT id, license_id, installation_id, event_type, result, suspicious, ip_hash, detail, created_at FROM activation_events ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT ?`,
      ...params,
      Math.min(o.limit ?? 100, 500),
    );
  }

  async listResetRequests(status = 'pending'): Promise<Record<string, unknown>[]> {
    return this.db.all('SELECT r.id, r.license_id, l.key_hint, r.requested_at, r.approved_at, r.status, r.reason, r.contact FROM reset_requests r JOIN licenses l ON l.id = r.license_id WHERE r.status = ? ORDER BY r.requested_at DESC LIMIT 200', status);
  }

  async stats(): Promise<Record<string, number>> {
    const n = async (sql: string, ...p: unknown[]) => (await this.db.first<{ n: number }>(sql, ...p))?.n ?? 0;
    const now = this.now();
    const jstDayStart = Math.floor((now + 9 * 3_600_000) / DAY) * DAY - 9 * 3_600_000;
    return {
      sales: await n("SELECT COUNT(*) AS n FROM purchase_records WHERE purchase_status = 'paid'"),
      issued: await n('SELECT COUNT(*) AS n FROM licenses'),
      active: await n("SELECT COUNT(*) AS n FROM licenses WHERE status = 'active'"),
      unused: await n("SELECT COUNT(*) AS n FROM licenses WHERE status = 'unused'"),
      stopped: await n("SELECT COUNT(*) AS n FROM licenses WHERE status IN ('suspended','revoked','refunded')"),
      // 本日認証した環境の数(最終認証日時から数える。更新ごとのログは書かない設計)
      authToday: await n("SELECT COUNT(*) AS n FROM installations WHERE status = 'active' AND last_verified_at >= ?", jstDayStart),
      failToday: await n("SELECT COUNT(*) AS n FROM activation_events WHERE result != 'ok' AND event_type IN ('activate','verify','refresh','release') AND created_at >= ?", jstDayStart),
      suspicious7d: await n('SELECT COUNT(*) AS n FROM activation_events WHERE suspicious = 1 AND created_at >= ?', now - 7 * DAY),
      pendingResets: await n("SELECT COUNT(*) AS n FROM reset_requests WHERE status = 'pending'"),
    };
  }

  async exportCsv(): Promise<string> {
    const rows = await this.listLicenses({ limit: 5000, max: 5000 }); // バックアップとして使えるよう全件(最大5000件)
    const cols = ['id', 'product_id', 'key_hint', 'status', 'purchase_reference', 'distribution_id', 'issued_at', 'active_installations', 'last_verified_at'];
    const dateCols = new Set(['issued_at', 'last_verified_at']);
    const cell = (v: unknown, col = '') => {
      // 日時は人が読める形(日本時間)にする
      if (dateCols.has(col) && typeof v === 'number') v = `${new Date(v + 9 * 3_600_000).toISOString().slice(0, 16).replace('T', ' ')} JST`;
      let s = v === null || v === undefined ? '' : String(v);
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // CSV インジェクション対策
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    return '﻿' + [cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c], c)).join(','))].join('\r\n') + '\r\n';
  }
}

export { constantTimeEqual };


