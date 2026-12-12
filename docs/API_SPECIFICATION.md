# API 仕様 (API_SPECIFICATION.md)

作成: 2026-12-02 / 実装: `src/license/server/handler.ts`、`service.ts`、`shared/protocol.ts`
ベースパス: `/api/v1`。時刻の単位は各項目に記載(トークン関連は epoch **秒**、チャレンジ・解除・DB は epoch **ミリ秒**)。
検証範囲はローカル(Vitest / Playwright / `wrangler dev --local`)のみで、本番 URL は【要記入】。

## 1. 共通

- リクエストボディ上限: **8 KiB**(`Content-Length` が超過、または本文の文字数が超過なら 400 `bad_request`)。`Content-Length` がない場合も本文を読んでから判定する。JSON のオブジェクト以外(配列・null・不正JSON)は 400。
- クライアントIP: `CF-Connecting-IP`(なければ `unknown`)を `HMAC(ペッパー, "ip|IP")` にして使用。生の IP は保存しない。
- エラー応答の形式: `{"ok":false,"error":"<code>","message":"<日本語>"}`

### 1.1 エラーコード(HTTP ステータスと利用者向けメッセージ)

| コード | HTTP | メッセージ(`protocol.ts`) |
|---|---|---|
| `bad_request` | 400(メソッド違いは 405) | 入力内容を確認してください。 |
| `invalid_license` | 403 | ライセンスキーを確認できませんでした。入力ミスがないか確認してください。 |
| `license_disabled` | 403 | このライセンスは現在ご利用いただけません。お問い合わせください。 |
| `already_registered` | 409 | このライセンスは既に別の端末環境で登録されています。機種変更の場合は登録解除の手続きを行ってください。 |
| `installation_conflict` | 409 | この環境は別のライセンスで登録されています。 |
| `challenge_invalid` | 400 | 認証の有効期限が切れました。もう一度お試しください。 |
| `signature_invalid` | 401 | 認証に失敗しました。 |
| `not_registered` | 404 | この環境はまだ登録されていません。ライセンスキーを入力してください。 |
| `reset_cooldown` | 429 | 登録解除は30日に1回までです。急ぎの場合は、お問い合わせください。 |
| `rate_limited` | 429 | 短時間に操作が集中しています。しばらくしてからお試しください。 |
| `unauthorized` | 401(Access の JWT が無い・不正。管理者の POST が同一オリジンでない場合は **403**、本文の `error` は同じ `unauthorized`) | 権限がありません。 |
| `not_found` | 404 | 見つかりませんでした。 |
| `conflict` | 409 | 既に登録されています。 |
| `internal` | 500 | サーバーでエラーが発生しました。しばらくしてからお試しください。 |

クライアント側の追加メッセージ(通信不能時): 「認証サーバーに接続できませんでした。通信状態を確認して、もう一度お試しください。」(`network`、サーバーは返さない)。

### 1.2 CORS とセキュリティヘッダ

| 対象 | 内容 |
|---|---|
| `/api/v1/license/*`(成功・エラーとも) | `Access-Control-Allow-Origin: *`、`Allow-Methods: POST, OPTIONS`、`Allow-Headers: Content-Type`、`Max-Age: 86400`。Cookie・資格情報は使わない(認証は署名とナンス) |
| `OPTIONS` | 204(CORS + 下記ヘッダ) |
| `/license/*` への `GET` など | 405 + `bad_request` |
| 管理 API・管理画面・404 | CORS ヘッダなし(同一オリジンのみ) |
| 全レスポンス共通 | `Cache-Control: no-store`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer` |
| `/admin` の HTML | 上記に加えて `Content-Security-Policy: default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` |

HSTS・`X-Frame-Options` は付けていない(HTTPS 強制は Cloudflare 側の設定に依存。【要確認】)。

### 1.3 レート制限(`LIMITS`、固定窓・D1)

固定窓で、窓あたり「ちょうど上限の回数まで」許可する(上限回数目までは通り、次の1回から拒否)。窓の境目では最大で上限の約2倍が通り得る。**先に読み取り、上限に達していたらカウンターを書かない**(拒否された呼び出しは `rate_limits` を更新しないので、攻撃されても D1 の書き込み回数を消費しにくい)。ただし `activate` と `release` は、拒否したことの記録として `activation_events` に `rate_limited` を1行書く(`challenge` と `reset-request` の拒否は何も書かない)。分散した攻撃(多数のIP)は制限できない(INFRA_COST_REPORT.md)。

| キー | 上限 | 窓 | 適用先 |
|---|---|---|---|
| `act:ip:<IPハッシュ>` | 12回 | 600秒 | `activate`(入力検証より前) |
| `act:key:<キーハッシュ>` | 8回 | 600秒 | `activate`(キーの正規化後・DB検索の前) |
| `ch:ip:<IPハッシュ>` | 60回 | 60秒 | `challenge` |
| `ver:ip:<IPハッシュ>` | 60回 | 60秒 | **`release` のみ**(verify / refresh は制限なし。チャレンジ側で制限) |
| `rst:ip:<IPハッシュ>` | 5回 | 3600秒 | `reset-request` |

チャレンジごとのインストール単位の制限は廃止した(IP 単位のみ)。verify / refresh は制限しない。成功した verify / refresh は `activation_events` に書かない(最終認証日時の更新だけ)。1回の更新サイクル(challenge + refresh)の D1 書き込みは、`rate_limits` の upsert 1 + `challenges` の insert 1 + `challenges` の delete 1 + `installations` の update 1 = 4 行(古い `rate_limits` の行の掃除による削除が後で加わる)。掃除は `limited()` が書き込みに進むたびに 1% の確率で実行し、`rate_limits(window_start)` の索引(`ix_rate_window`)で全表走査にならない。

## 2. 利用者向け API(`POST /api/v1/license/<route>`)

### 2.1 `activate` — 初回認証

要求: `{"key":"SAM-XXXX-XXXX-XXXX-XXXX","productId":"stock-assist-mobile","installationId":"<小文字16進32文字>","publicKey":{"kty":"EC","crv":"P-256","x":"…","y":"…"}}`
- キーは大文字小文字・ハイフン・空白の揺れと O→0、I/L→1 を補正。`productId` は1〜64文字。公開鍵は x, y だけを保存。

成功 200(`TokenResponse`):
```json
{"ok":true,"token":"<ES256 JWT>","serverTime":1764644400,"expiresAt":1764730800,"features":["assist","demo"],"licenseId":"<16桁16進>","keyHint":"ABCD"}
```
エラー: 400 `bad_request`(installationId・productId・公開鍵が不正)/ 403 `invalid_license`(存在しない・形式違い・製品違いを区別しない)/ 403 `license_disabled`(suspended・revoked・refunded)/ 409 `already_registered` / 409 `installation_conflict`(同じ installationId が別ライセンスで有効)/ 429 `rate_limited`。
同じ installationId + 同じ公開鍵が既に有効なら 200(冪等)。登録直前に停止された場合は登録を取り消して `license_disabled`。

### 2.2 `challenge` — ナンスの発行

要求: `{"installationId":"<32桁16進>","productId":"…"}`(`productId` は検証されない)
成功 200: `{"ok":true,"nonce":"<32桁16進>","expiresAt":<epochミリ秒>}`(有効120秒)。未登録の installationId にも発行する(登録の有無を漏らさない)。
エラー: 400 `bad_request` / 429 `rate_limited`。

### 2.3 `verify` / `refresh` — 継続認証(処理は同一。イベント種別の名前だけが異なる)

要求: `{"installationId":"…","productId":"…","nonce":"…","signature":"<base64url>"}`
- `signature` = ECDSA P-256 / SHA-256 の IEEE P1363 形式(64バイト)を base64url にしたもの(長さ80〜120文字)。署名対象は `sam-v1|<nonce>|<installationId>|<productId>`。
- 処理順: 形式確認 → ナンスを DELETE(署名の成否にかかわらず消費)→ 有効な登録を検索 → ライセンス・製品・状態の確認 → 署名検証 → `last_verified_at` 更新。成功時はイベントを書かない。

成功 200: `TokenResponse`(2.1 と同じ)。
エラー: 400 `bad_request` / 400 `challenge_invalid`(期限切れ・使用済み・存在しない・installationId 不一致)/ 404 `not_registered` / 403 `invalid_license` / 403 `license_disabled` / 401 `signature_invalid`。

### 2.4 `release` — 自主解除(機種変更)

要求: `refresh` と同じ(`installationId`, `productId`, `nonce`, `signature`)。登録済みインストールの鍵で署名できる場合のみ成功。
成功 200: `{"ok":true,"releasedAt":<epochミリ秒>}`。登録を `released`、ライセンスを `unused` にし、`reset_requests` に `self` を記録。
エラー: 上記 `refresh` と同じ + 429 `rate_limited`(IP 60回/分)/ 429 `reset_cooldown`(直近30日に自主解除済み)。

### 2.5 `reset-request` — 端末が使えない場合の申請

要求: `{"key":"SAM-…","productId":"…","reason":"<必須・500文字まで>","contact":"<必須・3文字以上・200文字まで>"}`(`productId` は使われない。`reason`・`contact` は前後の空白を除いて判定する。連絡先は、管理者が返信できるよう、メールアドレスや note のユーザー名など返信を受け取れるもの)
成功 200: `{"ok":true}`。**キーが存在しなくても同じ応答**。存在し保留中の申請がなければ `pending` を作る。
エラー: 400 `bad_request`(キーの形式不正、`reason` が空、または `contact` が3文字未満・未指定)/ 429 `rate_limited`。

## 3. 管理者向け(認証: Cloudflare Access)

すべて、`Cf-Access-Jwt-Assertion` ヘッダの JWT(RS256、`exp`・`nbf`・`aud`・`iss` を検証。公開鍵は `https://<ACCESS_TEAM_DOMAIN>/cdn-cgi/access/certs`、1時間キャッシュ)が正しい場合のみ。**`ACCESS_TEAM_DOMAIN` / `ACCESS_AUD` が空なら全拒否**(401 `unauthorized`)。変更系は POST のみ(GET では状態を変えない)。**管理者の POST は、同じオリジンのページからのものだけ受け付ける(CSRF 対策)**: `Origin` ヘッダがあればリクエストのオリジンと一致すること、なければ `Sec-Fetch-Site` が `same-origin` または `none` であること。満たさない(他サイトの `Origin`・`cross-site`・出所が分からない)場合は **403**(`error: "unauthorized"`)。判定の順は、まず Access の JWT(不正・なしは 401)、次に同一オリジン(403)。

| メソッド・パス | 内容 | 成功応答 | 主なエラー |
|---|---|---|---|
| `GET /admin`, `/admin/` | 管理画面 HTML(CSP つき)。`/admin/` 以外のサブパスは 404 | 200 HTML | 401 |
| `GET /api/v1/admin/licenses?q=&status=&product=&limit=&offset=` | 一覧。`limit` 既定50・上限200。`q` は ID 完全一致・末尾4文字(大文字化して完全一致)・購入参照/メモの部分一致・配布ID完全一致 | `{ok, licenses:[{id, product_id, key_hint, status, max_installations, purchase_reference, distribution_id, note, issued_at, revoked_at, active_installations, last_verified_at}]}` | 401 |
| `POST /api/v1/admin/licenses` | 発行。`{productId(必須), salesChannel(既定 note・40文字), purchaseReference(120), note(300), distributionId(60)}` | **201** `{ok, id, key, keyHint}`(平文のキーが見えるのはこの応答だけ) | 400 / 404(製品なし)/ 409 `conflict`(同じ販売チャネル+購入参照)/ 500 |
| `GET /api/v1/admin/licenses/export.csv` | CSV(UTF-8 BOM。列: id, product_id, key_hint, status, purchase_reference, distribution_id, issued_at, active_installations, last_verified_at。`=+-@` 等で始まる値は `'` を前置)。**全件(最大5000件)**。`issued_at` と `last_verified_at` は `YYYY-MM-DD HH:mm JST`(日本時間)で出力 | 200 `text/csv` | 401 |
| `GET /api/v1/admin/licenses/:id` | 詳細 | `{ok, license, installations, events(最新100), resetRequests, purchases}` | 404 |
| `POST …/:id/revoke` | 無効化(`revoked_at` を設定) | `{ok, status:"revoked"}` | 404 |
| `POST …/:id/suspend` | 一時停止 | `{ok, status:"suspended"}` | 404 |
| `POST …/:id/restore` | 再開。有効な登録があれば `active`、なければ `unused` | `{ok, status}` | 404 / 409(返金済みは再開不可) |
| `POST …/:id/refund` | 返金済み(`purchase_records` も `refunded` に) | `{ok, status:"refunded"}` | 404 |
| `POST …/:id/reset` | 登録を解除(`released`)、保留中の申請を `approved` に。状態が停止中でも変えない | `{ok:true}` | 404 |
| `POST …/:id/reissue` | 新キーに差し替え、旧キーと登録を無効化。新キーは1回だけ表示 | `{ok, key, keyHint}` | 404 / 403 `license_disabled`(無効・返金済み)/ 500 |
| `POST /api/v1/admin/resets/:id/reject` | 機種変更・紛失の申請を却下(`status` を `rejected` にし、`approved_at` に処理日時を入れる)。申請者への連絡は自動では行われない | `{ok:true}` | 404 `not_found`(存在しない、または保留中でない=処理済みの申請)/ 401 / 403 |
| `GET /api/v1/admin/events?suspicious=1&license=&limit=` | イベント。`limit` 既定100・上限500。`ip_hash` を含む | `{ok, events:[…]}` | 401 |
| `GET /api/v1/admin/resets?status=pending` | 申請一覧(最大200件。`status` 既定 `pending`) | `{ok, requests:[{id, license_id, key_hint, requested_at, approved_at, status, reason, contact}]}` | 401 |
| `GET /api/v1/admin/stats` | 集計 | `{ok, stats:{sales, issued, active, unused, stopped, authToday, failToday, suspicious7d, pendingResets}}` | 401 |

- 管理操作は `activation_events` に次の種別で記録し、操作者のメール(Access の JWT から取得。なければ `unknown`)を `detail` に入れる: 発行 `admin_issue`、再発行 `admin_reissue`、`admin_revoke` / `admin_suspend` / `admin_restore` / `admin_refund`、登録解除 `admin_reset`、却下 `admin_reset_reject`(却下は対象ライセンスの履歴に残る)。ただし、状態遷移の制限は `restore` の「返金済み不可」だけで、他は任意の状態から実行できる(DATABASE_SCHEMA.md)。
- `authToday` / `failToday` は日本時間(UTC+9)の0時から数える。`authToday` は、本日認証した**有効な環境の数**で、`installations.last_verified_at` から数える(成功した認証・更新はイベントを書かないため)。`failToday` は `activation_events` の失敗(`result` が `ok` 以外。種別 activate/verify/refresh/release)の件数。
- 未知のパス・メソッド違い(例: GET での `revoke`)は 404 `not_found`。

## 4. 想定外のサーバー障害時の挙動

ハンドラ内の例外(D1 の上限超過を含む)は 500 `internal` を返す。Workers 自体が上限超過で返すエラー(Error 1027 / 1102)は JSON ではない可能性がある。クライアントは `license_disabled` / `not_registered` / `signature_invalid` / `invalid_license` 以外の失敗では停止せず、保存済みトークンの期限(最大24時間)まで使える。
