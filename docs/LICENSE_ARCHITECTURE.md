# ライセンス認証 アーキテクチャ (LICENSE_ARCHITECTURE.md)

作成: 2026-12-02 / 対象: Stock Assist Mobile のライセンス認証(販売用ビルド)

**検証範囲: Vitest(`node:sqlite`)、Playwright(Chromium)、`wrangler dev --local`(workerd)のみ。実機 iPhone と Cloudflare 本番は未検証。完全なコピー防止ではない。**

## 1. 構成要素

| 要素 | 場所 | 役割 |
|---|---|---|
| 販売用 `.user.js` | `src/mobile/**`、`src/license/client/**` | 認証画面、トークン検証、更新、解除申請。サーバーの公開鍵だけを埋め込む |
| クライアント | `client.ts` / `keystore.ts` / `transport.ts` | 状態管理、インストール鍵の保管、`GM.xmlHttpRequest` → `fetch` の順で通信 |
| 共有コード | `src/license/shared/*` | キー形式、プロトコル(署名対象文字列・日本語メッセージ)、ES256 トークン、HMAC |
| Worker | `src/license/server/worker.ts` / `handler.ts` | HTTP 入口、CORS・ヘッダ、ルーティング、管理者認証 |
| サービス | `service.ts` | 認証ロジック。DB は `Db` インターフェース越し(本番 D1 / テスト node:sqlite) |
| Access 検証 | `access.ts` | `Cf-Access-Jwt-Assertion`(RS256)を検証。未設定なら全拒否 |
| 管理画面 | `adminPage.ts` | 単一ページ。Worker が `/admin` で配信 |
| D1 | `license-server/migrations/0001_init.sql` | 永続データ(DATABASE_SCHEMA.md) |
| 鍵生成 | `scripts/license-keys.mjs` | 署名鍵ペア(ES256)とペッパーを生成。`--signing-only` で署名鍵だけを作る(`pepper.txt` を作らない。署名鍵の交換用) |
| ビルド | `scripts/build-mobile.mjs` | 公開鍵・接続先の埋め込み、難読化 |
| 実機検証用スクリプト | `src/mobile/licensecheck/index.ts`(`node scripts/build-mobile.mjs licensecheck` → `StockAssist-LicenseCheck.user.js`。本番ホスト限定) | iPhone 実機で GM ストレージ・Web Crypto の非抽出鍵・IndexedDB の鍵保管・認証サーバーへの通信が使えるかを画面に表示する(販売物ではない)。実機での実行結果はまだ無い |

```mermaid
flowchart LR
  U["iPhone Safari + Userscripts<br/>販売用 .user.js"] -- "POST /api/v1/license/*<br/>(Cookieなし)" --> W["Cloudflare Worker"]
  A["管理者ブラウザ"] -- "/admin, /api/v1/admin/*<br/>Cloudflare Access" --> W
  W --> D[("D1")]
  W -. "JWKS 取得(1時間キャッシュ)" .-> CF["https://チーム名.cloudflareaccess.com/cdn-cgi/access/certs"]
```

## 2. シーケンス

### 2.1 初回認証 (activate)

```mermaid
sequenceDiagram
  participant C as クライアント
  participant W as Worker
  participant D as D1
  C->>C: キーを正規化 / installationId(128bit) と ECDSA P-256 鍵を生成・保管
  C->>W: POST activate {key, productId, installationId, publicKey}
  W->>D: レート制限(IP): 先に読む。上限なら書かずに拒否 / 未満なら加算
  W->>D: レート制限(キーのハッシュ): 同様に先に読み、未満なら加算
  W->>D: licenses を key_hash で検索 / products 確認
  alt 停止・無効・返金済み
    W-->>C: 403 license_disabled(疑いとして記録)
  else 同じ installationId+公開鍵が登録済み
    W-->>C: 200 トークン(冪等)
  else 空きスロットあり
    W->>D: installations INSERT (slot) / licenses を active に
    W->>D: events INSERT(ok)
    W-->>C: 200 ES256 トークン(24h)
  else 上限に達している
    W->>D: events INSERT(already_registered, suspicious)
    W-->>C: 409 already_registered
  end
  C->>C: 公開鍵でトークン署名・製品・installationId を検証して保存
```

### 2.2 継続認証 (refresh / verify)

```mermaid
sequenceDiagram
  participant C as クライアント
  participant W as Worker
  participant D as D1
  Note over C: 発行から6時間以上(または期限の1時間前)で開始。<br/>販売5分前・購入フロー中は延期
  C->>W: POST challenge {installationId, productId}
  W->>D: レート制限(IP): 先に読み、未満なら加算 / challenges INSERT(nonce, 120秒)<br/>(上限なら何も書かずに 429)
  W-->>C: nonce
  C->>C: 署名 = ECDSA(sam-v1|nonce|installationId|productId)
  C->>W: POST refresh {installationId, productId, nonce, signature}
  W->>D: challenges DELETE(ナンスを必ず消費)
  W->>D: installation / license / product を確認、状態チェック、署名検証(verify / refresh 自体はレート制限しない)
  W->>D: installations.last_verified_at 更新(成功時のイベントは書かない)
  W-->>C: 200 新しいトークン
  Note over C: license_disabled / not_registered / signature_invalid / invalid_license なら<br/>disabled として猶予なしで停止。通信障害・5xx は停止しない。<br/>license_disabled(停止・無効)のときは登録情報(インストールIDと鍵)を残し、<br/>10分おきに更新を試みる → 再開されれば再認証なしで復帰。<br/>それ以外(解除・署名不一致など)は新しい環境として再認証が必要
```

### 2.3 自主解除 (release)

```mermaid
sequenceDiagram
  participant C as 旧端末
  participant W as Worker
  participant D as D1
  C->>W: challenge → release {installationId, productId, nonce, signature}
  W->>D: レート制限(IP, release のみ) / ナンス消費 / 署名検証(登録済みの鍵)
  W->>D: 直近30日に reset_requests(status='self') があるか
  alt あり
    W-->>C: 429 reset_cooldown
  else なし
    W->>D: installations → released / licenses → unused
    W->>D: reset_requests INSERT(self) / events INSERT(ok)
    W-->>C: 200 {releasedAt}
    C->>C: 鍵と保存状態を削除
  end
```

### 2.4 紛失時の申請 (reset-request → 管理者承認)

```mermaid
sequenceDiagram
  participant C as 新端末(署名なし)
  participant W as Worker
  participant D as D1
  participant A as 管理者(Access)
  C->>W: POST reset-request {key, productId, reason, contact}
  W->>D: レート制限(IP 5回/時)。キー・理由・連絡先(3文字以上)のどれかが欠けると 400
  W->>D: キーが存在し保留中の申請がなければ pending を INSERT
  W-->>C: 200 {ok:true}(キーの有無を区別しない)
  A->>W: GET /api/v1/admin/resets → 本人確認(購入参照など。人手)
  alt 解除する
    A->>W: POST /api/v1/admin/licenses/:id/reset
    W->>D: 登録を released / pending を approved / events INSERT(admin_reset)
    C->>W: 新端末で activate
  else 却下する
    A->>W: POST /api/v1/admin/resets/:id/reject
    W->>D: status を rejected に / events INSERT(admin_reset_reject)。存在しない・処理済みなら 404
  end
```

## 3. キーとトークンの設計

| 対象 | 設計 | 理由 |
|---|---|---|
| ライセンスキー | `SAM-` + 16文字(Crockford Base32)= 80bit の `crypto.getRandomValues`。DBには `HMAC-SHA256(ペッパー, "key|正規化キー")` と末尾4文字のみ | DB が漏れてもキーを復元できない。80bit なので総当たりは非現実的(さらにレート制限) |
| インストールID | クライアントが生成する128bit のランダム16進 | 登録の識別子。単独では認証に使えない(署名が必要) |
| インストール鍵 | ECDSA P-256。公開鍵(JWK の x,y のみ)をサーバーに登録。秘密鍵は送らない | 署名できる = 登録された環境にある鍵を持っている、の証明 |
| ナンス | 128bit、120秒、1回限り。署名対象は `sam-v1\|nonce\|installationId\|productId` | リプレイ・他インストール・他製品への転用を防ぐ |
| サーバー署名鍵 | ES256(P-256)。秘密鍵は `wrangler secret`(`SIGNING_KEY_JWK`)。公開鍵はビルドに埋め込む | クライアントは検証だけ行い、トークンを作れない |
| トークン | JWT 形式。`{v, lid, pid, iid, iat, exp(=iat+24h), feat, jti}`。ヘッダは固定で `alg` の差し替えを拒否。`kid` なし | 24時間 = オフライン猶予の上限。鍵交換は再配布を伴う |
| ペッパー | `PEPPER`(secret)。キーと IP のハッシュに使用 | **紛失・変更すると全キーのハッシュが一致しなくなり、全ライセンスが使えなくなる**(再発行が必要)。安全な場所へ控える |
| IP | `HMAC(ペッパー, "ip\|IP")` のみ保存 | 生のIPを持たない |

保管方式(`keystore.ts`): ① 非抽出の `CryptoKey` を IndexedDB に保存(書き込み後に読み戻して確認)→ ② だめなら JWK を GM ストレージへ(抽出可能)→ ③ それもだめならメモリ(再起動で消え、再認証が必要)。

## 4. 信頼境界

```
[購入者の端末: 信頼しない]  .user.js、GM ストレージ、IndexedDB、端末の時計
        │  HTTPS(署名とナンスで認証。Cookie・資格情報なし)
[Cloudflare Worker: 信頼する] 認証判定、署名、D1 への書き込み
        │
[D1 / secrets: 信頼する]     key_hash、公開鍵、状態、署名秘密鍵、ペッパー
[管理者: Access で認証]       /admin と /api/v1/admin/*(Worker 内でも JWT を再検証。変更操作(POST)は同一オリジンのみ)
```

## 5. サーバーが強制すること / 改変されたクライアントが回避できること

率直に述べます。**製品の機能(購入支援パネル)はすべて端末内の `.user.js` で動きます。サーバーは機能を提供しておらず、止められるのは「認証の更新に応じること」だけです。** 認証結果で機能を止めるのはクライアントのコードなので、そのコードが改変されれば止まりません。

| 区分 | 内容 |
|---|---|
| サーバーが強制する | キーの有効性、1ライセンス=1有効登録(DBの一意制約)、署名の検証、ナンスの1回限り、レート制限、ライセンス状態(停止・無効・返金)、自主解除のクールダウン(30日)と署名要件、管理APIの認証、キー平文を保存しない |
| クライアントだけが強制する(回避可能) | 認証画面でのゲート(`isLocked`)、トークンの期限判定、6時間での更新判断、`disabled` の保持、時計の巻き戻し検出、トークン署名の検証(公開鍵はファイル内) |
| 改変された `.user.js` | 認証チェックを丸ごと飛ばせる。難読化は解析の手間を増やすだけで、防げない |
| 状態・鍵の複製 | 代替方式(抽出可能な JWK を GM ストレージに保存)では、保存内容のコピーで別端末も同一環境として認証できる(テストで確認済みの限界)。複製の検知はしていない |
| 非抽出鍵の位置 | IndexedDB は「今開いているページ(対象サイト)のオリジン」に属し、スクリプトは content スコープで動くため、**対象サイト側のスクリプトが同じ保存領域を開いて、鍵を使った署名(取り出しではない)を理論上行える**。取り出せないが「使える」。実機での挙動は未検証 |
| バックアップ・iCloud | GM ストレージ(代替方式の鍵や状態)がバックアップ・iCloud 同期に含まれて複製される可能性。**未検証** |
| 失効の遅れ | 停止・無効化は、端末が次に更新したとき(トークン発行から6時間以上たち、30分ごとの確認または次回起動で更新)に反映される。**最大で約6.5時間**。通信できずオフラインのままの端末は、トークンの期限(最大24時間)まで使える(仕様)。即時の失効はできない |

## 6. 残存リスク

深刻度は設計上の影響度の目安(H: 高 / M: 中 / L: 低)。

| # | リスク | 深刻度 | 現状の緩和 | 追加で必要なこと |
|---|---|---|---|---|
| 1 | 改変した `.user.js` で認証を回避される | H(原理的に防げない) | 難読化(補助)。購入者単位の管理を目的とする | 販売ページで「完全なコピー防止ではない」前提を守る。規約で禁止 |
| 2 | 抽出可能な鍵・状態の複製 | M | 非抽出鍵を第一候補にした | 複製の検知(同時利用の監視など)は未実装 |
| 3 | 対象サイトのスクリプトによる鍵の「使用」・削除 | L〜M | 秘密鍵は取り出せない | 実機での確認 |
| 4 | Safari のサイトデータ削除等で鍵が消える → 再認証が `already_registered` になり、管理者の解除が必要 | M | 申請フォームを用意 | 発生頻度は未確認。FAQ に記載 |
| 5 | 署名鍵・ペッパーの漏えい / 紛失 | H | secret として保管、リポジトリに入れない | 控えの保管。鍵交換手順(再配布)の整備【要記入】 |
| 6 | 無料枠の使い切りによる停止(チャレンジは未認証で誰でも書き込み可) | M〜H | IP 単位 60回/分。制限は先に読み取り、上限に達したら書かない(上限を超える呼び出しは書き込みを消費しない)。猶予24時間で既存利用者は直ちには止まらない | **分散した攻撃(多数のIP)は防げない**。1つのIPが上限ちょうどで呼び続けても書き込みを消費する。初回認証・解除の拒否は記録のため1行書く。INFRA_COST_REPORT.md。Cloudflare 側の保護(WAF・レート制限ルール)が無料で使えるかは未確認 |
| 7 | Cloudflare の規約・無料サービスの終了(§2.6) | M | D1 のエクスポートを定期取得する(手順【要記入】) | 管理画面の CSV は全件(最大5000件)を出すようになったが、D1 自体のバックアップ手順は未整備 |
| 8 | 管理者アカウントの乗っ取り | H | Access(RS256 を Worker でも検証) | IdP 側の多要素認証の設定【要記入】 |
| 9 | 管理 API の POST への CSRF(Access の Cookie はブラウザが自動で付けるため) | L | **対策済み**: POST は `Origin` がリクエストのオリジンと一致するか `Sec-Fetch-Site` が `same-origin`/`none` の場合のみ受け付け、それ以外は403。認証(Access の JWT)を先に確認する。管理API は CORS を許可しない。自動テストあり | 実際の Cloudflare Access 経由での確認(未実施)。Cookie の SameSite 属性は未確認 |
| 10 | 紛失申請の本人確認が人手 | M | 購入参照との突き合わせ、疑いイベントの確認 | 手順書の整備 |
| 11 | キー漏えい時、正規購入者より先に第三者が認証できる | M | `already_registered` を疑いとして記録。再発行 | 販売手順でキーの取扱いを案内 |
| 12 | `activation_events` の無期限の蓄積(IP ハッシュを含む) | L | なし | 180日で削除(INFRA_COST_REPORT.md の TODO) |
| 13 | `rate_limits` 掃除の全表走査で D1 読み取りが増える | L | **対策済み**: `ix_rate_window`(`window_start` の索引)を追加し、掃除(確率1%)が全表走査にならない | 実測で確認(未実施) |

## 7. Cloudflare Pages をやめて、管理画面を Worker から配信する理由

- 構成要素が少ない: デプロイ対象が Worker 1つで、`wrangler.toml` も1つ。Pages のプロジェクト・ビルド・別ドメインを管理しなくてよい。
- Access のアプリケーションが1つで済む: `/admin` と `/api/v1/admin/*` を同じホストの同じ Access アプリで保護できる。画面と API が同一オリジンになり、管理 API に CORS を開ける必要がない。
- 認証の二重化: Access のエッジでの保護に加えて、Worker が JWT を検証する(設定が空なら全拒否)。
- 注意: Access のアプリケーションは**パス単位**で設定し、利用者向けの `/api/v1/license/*` を含めないこと(含めると購入者の端末から認証できなくなる)。設定手順は【要記入】(未検証)。Cloudflare Access が `workers.dev` のホスト名を保護できるかは【未確認】。デプロイ後にオーナーが、管理画面はログインが必要で、購入者向け API はログインなしで届くことの両方を確かめる(DEPLOYMENT_GUIDE.md)。

## 8. 検証状況

| 項目 | 状態 |
|---|---|
| サーバーロジック(Vitest + node:sqlite) | 自動テストあり(Cloudflare Access の JWT 検証 `access.test.ts` を含む)。件数と最新の実行結果は [TEST_REPORT.md](../TEST_REPORT.md) |
| ブラウザ E2E(Playwright Chromium、iPhone エミュレーション) | 自動テストあり |
| `wrangler dev --local`(workerd) | ローカルでの動作確認のみ |
| 実機 iPhone(Safari + Userscripts) | **未実施**(検証用スクリプト `StockAssist-LicenseCheck.user.js` は用意済み。実機での実行結果はまだ無い) |
| Cloudflare 本番・Access 連携 | **未実施** |
