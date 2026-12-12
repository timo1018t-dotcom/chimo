/** クライアントとサーバーが共有する、認証プロトコルの定義。 */
export const API_PREFIX = '/api/v1';

/** チャレンジに署名する文字列。ナンス・インストールID・製品IDに束縛する(使い回しできない)。 */
export const signingInput = (nonce: string, installationId: string, productId: string): string =>
  `sam-v1|${nonce}|${installationId}|${productId}`;

export type ErrorCode =
  | 'bad_request'
  | 'invalid_license' // キーが存在しない・形式が違う・製品が違う(区別しない)
  | 'license_disabled' // 一時停止・無効・返金済み
  | 'already_registered' // 別のインストールで登録済み
  | 'installation_conflict'
  | 'challenge_invalid' // 期限切れ・使用済み・存在しない
  | 'signature_invalid'
  | 'not_registered'
  | 'reset_cooldown'
  | 'rate_limited'
  | 'unauthorized'
  | 'not_found'
  | 'conflict'
  | 'internal';

/** 利用者に見せる日本語メッセージ(原因を細かく漏らさない) */
export const MESSAGES: Record<ErrorCode, string> = {
  bad_request: '入力内容を確認してください。',
  invalid_license: 'ライセンスキーを確認できませんでした。入力ミスがないか確認してください。',
  license_disabled: 'このライセンスは現在ご利用いただけません。お問い合わせください。',
  already_registered:
    'このライセンスは既に別の端末環境で登録されています。機種変更の場合は登録解除の手続きを行ってください。',
  installation_conflict: 'この環境は別のライセンスで登録されています。',
  challenge_invalid: '認証の有効期限が切れました。もう一度お試しください。',
  signature_invalid: '認証に失敗しました。',
  not_registered: 'この環境はまだ登録されていません。ライセンスキーを入力してください。',
  reset_cooldown: '登録解除は30日に1回までです。急ぎの場合は、お問い合わせください。',
  rate_limited: '短時間に操作が集中しています。しばらくしてからお試しください。',
  unauthorized: '権限がありません。',
  not_found: '見つかりませんでした。',
  conflict: '既に登録されています。',
  internal: 'サーバーでエラーが発生しました。しばらくしてからお試しください。',
};

export interface ActivateRequest {
  key: string;
  productId: string;
  installationId: string;
  publicKey: JsonWebKey;
}
export interface ChallengeRequest {
  installationId: string;
  productId: string;
}
export interface ProofRequest {
  installationId: string;
  productId: string;
  nonce: string;
  /** base64url(ECDSA P-256 / SHA-256 署名, IEEE P1363) */
  signature: string;
}
export interface ResetRequestBody {
  key: string;
  productId: string;
  reason: string;
  contact: string;
}

export interface TokenResponse {
  ok: true;
  token: string;
  /** サーバー時刻(epoch 秒)。端末の時計ずれの検出用 */
  serverTime: number;
  expiresAt: number;
  features: string[];
  licenseId: string;
  keyHint: string;
}
export interface ChallengeResponse {
  ok: true;
  nonce: string;
  expiresAt: number;
}
export interface ErrorResponse {
  ok: false;
  error: ErrorCode;
  message: string;
}
