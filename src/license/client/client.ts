import type { Kv } from '../../mobile/storage/kv';
import { b64urlEncode, randomHex } from '../shared/encoding';
import { normalizeKey } from '../shared/keyformat';
import { API_PREFIX, MESSAGES, signingInput, type ErrorCode } from '../shared/protocol';
import { importPublicJwk, verifyTokenSignature, type TokenPayload } from '../shared/token';
import type { InstallKey, KeyStore } from './keystore';
import { NetworkError, type Transport } from './transport';

/**
 * 販売用ファイル側のライセンス認証。サーバーの秘密鍵・管理者のキーは持たない(公開鍵だけを埋め込む)。
 *
 * 状態:
 *  - unlicensed: 未認証(初回認証が必要)
 *  - licensed:   有効(署名つきトークンが有効期限内)
 *  - expired:    有効期限切れ。通信できれば自動で更新する。更新できるまで利用停止。
 *  - disabled:   サーバーが「無効・停止・登録解除済み」と返した。猶予は適用しない。
 *
 * 通信障害時の猶予: トークンの有効期間(24時間)そのものが猶予。直近の正常認証から最大24時間まで使える。
 * ただしトークンの署名が不正・インストール不一致・無効が確認済みの場合は猶予なし。
 * (クライアントのコードは改変され得るため、これは「不正防止の完全な手段」ではなく、抑止のための仕組み)
 */
export type LicenseStateName = 'unlicensed' | 'licensed' | 'expired' | 'disabled';

export interface LicenseStatus {
  state: LicenseStateName;
  keyHint?: string;
  licenseId?: string;
  /** 直近の正常認証(epoch ms) */
  lastVerifiedAt?: number;
  /** トークンの有効期限(epoch ms) */
  expiresAt?: number;
  features: string[];
  /** 利用者に見せる補足(日本語) */
  note?: string;
}

interface Stored {
  installationId: string;
  token?: string;
  licenseId?: string;
  keyHint?: string;
  lastVerifiedAt?: number;
  /** サーバーから見て登録が無効になったと分かった(無効・停止・解除) */
  /** 直近で、サーバーに更新を試みた時刻(epoch ms)。停止中のライセンスを再試行する間隔の判定に使う */
  lastAttemptAt?: number;
  disabled?: boolean;
  disabledReason?: ErrorCode;
}

export interface ClientConfig {
  kv: Kv;
  keyStore: KeyStore;
  transport: Transport;
  /** 認証サーバーの URL(例 https://license.example.workers.dev) */
  apiBase: string;
  productId: string;
  /** サーバー署名の公開鍵(JWK)。ビルド時に埋め込む */
  serverPublicJwk: JsonWebKey;
  now?: () => number;
  /** この間にトークンが残っていれば更新しない(既定: 発行から6時間経つまで) */
  refreshAfterMs?: number;
}

export type ActionResult =
  | { ok: true; status: LicenseStatus }
  | { ok: false; error: ErrorCode | 'network'; message: string; status: LicenseStatus };

const STATE_KEY = 'license';

export class LicenseClient {
  private now: () => number;
  private verifyKey: Promise<CryptoKey>;
  private verified = new Map<string, TokenPayload>();
  private refreshing: Promise<ActionResult> | null = null;

  constructor(private c: ClientConfig) {
    this.now = c.now ?? Date.now;
    this.verifyKey = importPublicJwk(c.serverPublicJwk);
  }

  private url(path: string): string {
    return `${this.c.apiBase.replace(/\/+$/, '')}${API_PREFIX}/license/${path}`;
  }
  private async load(): Promise<Stored | null> {
    return this.c.kv.get<Stored | null>(STATE_KEY, null);
  }
  private save(s: Stored): Promise<void> {
    return this.c.kv.set(STATE_KEY, s);
  }

  /** トークンの署名・製品・インストールIDを検証して payload を返す。改ざんされていれば null。 */
  private async payload(s: Stored): Promise<TokenPayload | null> {
    if (!s.token) return null;
    let p = this.verified.get(s.token) ?? null;
    if (!p) {
      p = await verifyTokenSignature(s.token, await this.verifyKey);
      if (!p) return null;
      this.verified.set(s.token, p);
    }
    if (p.pid !== this.c.productId || p.iid !== s.installationId) return null;
    return p;
  }

  async status(): Promise<LicenseStatus> {
    const s = await this.load();
    if (!s || !s.token) return { state: 'unlicensed', features: [] };
    if (s.disabled) {
      return { state: 'disabled', features: [], ...(s.keyHint ? { keyHint: s.keyHint } : {}), note: MESSAGES[s.disabledReason ?? 'license_disabled'] };
    }
    const p = await this.payload(s);
    if (!p) return { state: 'unlicensed', features: [], note: '認証情報を確認できませんでした。もう一度認証してください。' };
    const t = this.now();
    const base = { keyHint: s.keyHint, licenseId: p.lid, features: p.feat, expiresAt: p.exp * 1000, ...(s.lastVerifiedAt ? { lastVerifiedAt: s.lastVerifiedAt } : {}) };
    // 端末の時計を過去に戻して有効期間を延ばす操作を検出する
    if (s.lastVerifiedAt && t < s.lastVerifiedAt - 5 * 60_000) {
      return { ...clean(base), state: 'expired', features: [], note: '端末の時計が正しくない可能性があります。時刻を確認して、通信できる状態で開き直してください。' };
    }
    if (t >= p.exp * 1000) return { ...clean(base), state: 'expired', features: [], note: '認証の有効期限が切れました。通信できる状態で開き直すと、自動で更新します。' };
    return { ...clean(base), state: 'licensed' };
  }

  /** 利用してよい状態か(猶予を含む)。購入支援の起動前に呼ぶ。通信はしない。 */
  async isAllowed(): Promise<boolean> {
    return (await this.status()).state === 'licensed';
  }

  // ------------------------------------------------------------------ 初回認証
  async activate(keyInput: string): Promise<ActionResult> {
    const key = normalizeKey(keyInput);
    if (!key) return this.fail('invalid_license');
    let s = (await this.load()) ?? { installationId: randomHex(16) };
    let ik = await this.c.keyStore.load();
    // 一時停止・無効化された場合(license_disabled)は、同じ環境のまま残す。再開されたときに同じ登録で復帰できるように。
    // 登録が解除された・署名が合わないなど、登録そのものが使えなくなった場合だけ、新しい環境として作り直す。
    if (!ik || (s.disabled && s.disabledReason !== 'license_disabled')) {
      // 鍵が無い、または以前の登録が無効になった場合は、新しい環境として作り直す
      await this.c.keyStore.clear();
      ik = await this.c.keyStore.create();
      s = { installationId: randomHex(16) };
    }
    await this.save(s);
    const res = await this.post('activate', { key, productId: this.c.productId, installationId: s.installationId, publicKey: ik.publicJwk });
    if (res.kind === 'network') return this.fail('network');
    if (!res.ok) return this.fail(res.error);
    return this.accept(s, res.body);
  }

  private async accept(s: Stored, body: Record<string, unknown>): Promise<ActionResult> {
    const token = String(body['token'] ?? '');
    const p = await verifyTokenSignature(token, await this.verifyKey);
    if (!p || p.pid !== this.c.productId || p.iid !== s.installationId) return this.fail('signature_invalid'); // サーバーからの応答が不正
    const next: Stored = { installationId: s.installationId, token, licenseId: p.lid, keyHint: String(body['keyHint'] ?? s.keyHint ?? ''), lastVerifiedAt: this.now() };
    await this.save(next);
    this.verified.set(token, p);
    return { ok: true, status: await this.status() };
  }

  // ------------------------------------------------------------------ 継続認証
  /** 更新が必要か(発行から一定時間が経った、または期限が近い、または未取得) */
  async needsRefresh(): Promise<boolean> {
    const s = await this.load();
    if (!s?.token) return false; // 未認証は activate が必要
    if (s.disabled) {
      // 一時停止・無効化中は、10分おきに確認する(再開されたら自動で復帰する)。それ以外の無効は再認証が必要。
      return s.disabledReason === 'license_disabled' && this.now() - (s.lastAttemptAt ?? 0) >= 10 * 60_000;
    }
    const p = await this.payload(s);
    if (!p) return true;
    const t = this.now();
    return t - p.iat * 1000 >= (this.c.refreshAfterMs ?? 6 * 3_600_000) || t >= p.exp * 1000 - 3_600_000;
  }

  /** 必要なときだけ更新する。同時に何度呼ばれても通信は1回。 */
  refreshIfNeeded(): Promise<ActionResult | null> {
    return this.needsRefresh().then((n) => (n ? this.refresh() : null));
  }

  refresh(): Promise<ActionResult> {
    if (!this.refreshing) {
      this.refreshing = this.doRefresh().finally(() => {
        this.refreshing = null;
      });
    }
    return this.refreshing;
  }

  private async doRefresh(): Promise<ActionResult> {
    const proof = await this.prove();
    if (!proof.ok) return proof.result;
    const res = await this.post('refresh', proof.body);
    if (res.kind === 'network') return this.fail('network'); // 通信障害: 保存済みトークンの有効期間内は猶予
    if (!res.ok) return this.serverRejected(proof.state, res.error);
    return this.accept(proof.state, res.body);
  }

  /** チャレンジを取得して、インストール固有の秘密鍵で署名する */
  private async prove(): Promise<{ ok: true; body: Record<string, unknown>; state: Stored; key: InstallKey } | { ok: false; result: ActionResult }> {
    const s = await this.load();
    const ik = await this.c.keyStore.load();
    if (!s || !ik) return { ok: false, result: await this.fail('not_registered') };
    const ch = await this.post('challenge', { installationId: s.installationId, productId: this.c.productId });
    if (ch.kind === 'network') return { ok: false, result: await this.fail('network') };
    if (!ch.ok) return { ok: false, result: await this.fail(ch.error) };
    const nonce = String(ch.body['nonce'] ?? '');
    const sig = await ik.sign(new TextEncoder().encode(signingInput(nonce, s.installationId, this.c.productId)));
    return { ok: true, key: ik, state: s, body: { installationId: s.installationId, productId: this.c.productId, nonce, signature: b64urlEncode(sig) } };
  }

  /** サーバーが「この登録は使えない」と明確に返した場合。猶予は適用せず、すぐ利用停止にする。 */
  private async serverRejected(s: Stored, error: ErrorCode): Promise<ActionResult> {
    if (error === 'license_disabled' || error === 'not_registered' || error === 'signature_invalid' || error === 'invalid_license') {
      await this.save({ ...s, disabled: true, disabledReason: error, lastAttemptAt: this.now() });
    }
    return this.fail(error);
  }

  // ------------------------------------------------------------------ 登録解除(機種変更)
  async release(): Promise<ActionResult> {
    const proof = await this.prove();
    if (!proof.ok) return proof.result;
    const res = await this.post('release', proof.body);
    if (res.kind === 'network') return this.fail('network');
    if (!res.ok) return this.fail(res.error);
    await this.c.keyStore.clear();
    await this.c.kv.del(STATE_KEY);
    this.verified.clear();
    return { ok: true, status: await this.status() };
  }

  async requestReset(keyInput: string, reason: string, contact: string): Promise<ActionResult> {
    const key = normalizeKey(keyInput);
    if (!key) return this.fail('invalid_license');
    const res = await this.post('reset-request', { key, productId: this.c.productId, reason, contact });
    if (res.kind === 'network') return this.fail('network');
    if (!res.ok) return this.fail(res.error);
    return { ok: true, status: await this.status() };
  }

  // ------------------------------------------------------------------ 通信の下請け
  private async post(route: string, body: unknown): Promise<{ kind: 'ok'; ok: true; body: Record<string, unknown> } | { kind: 'error'; ok: false; error: ErrorCode } | { kind: 'network' }> {
    try {
      const r = await this.c.transport.post(this.url(route), body);
      if (r.status >= 200 && r.status < 300 && r.body['ok'] === true) return { kind: 'ok', ok: true, body: r.body };
      const code = String(r.body['error'] ?? '') as ErrorCode;
      return { kind: 'error', ok: false, error: code in MESSAGES ? code : r.status >= 500 ? 'internal' : 'bad_request' };
    } catch (e) {
      if (e instanceof NetworkError) return { kind: 'network' };
      return { kind: 'network' };
    }
  }

  private async fail(error: ErrorCode | 'network'): Promise<ActionResult> {
    return {
      ok: false,
      error,
      message: error === 'network' ? '認証サーバーに接続できませんでした。通信状態を確認して、もう一度お試しください。' : MESSAGES[error],
      status: await this.status(),
    };
  }

  /** 診断用(画面の「この端末の状態」に出す) */
  async diagnostics(): Promise<{ transport: string; keyStore: string; installationId: string }> {
    const s = await this.load();
    const k = await this.c.keyStore.load();
    return { transport: this.c.transport.kind, keyStore: k?.kind ?? '-', installationId: s ? `${s.installationId.slice(0, 6)}…` : '-' };
  }
}

function clean<T extends Record<string, unknown>>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}
