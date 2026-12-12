# データベース設計 (DATABASE_SCHEMA.md)

作成: 2026-12-02 / 元: `license-server/migrations/0001_init.sql`(Cloudflare D1 = SQLite)
時刻はすべて **epoch ミリ秒(UTC)**。テストは同じ SQL を `node:sqlite` で実行(Cloudflare 本番の D1 は未使用)。

## 1. テーブル一覧

### products(製品)

| 列 | 型・制約 | 理由 |
|---|---|---|
| `id` | TEXT PK | 製品ID(例 `stock-assist-mobile`)。トークンの `pid` と署名対象に入る |
| `name` | TEXT NOT NULL | 表示名 |
| `status` | `active`/`inactive` CHECK | `inactive` の製品では認証・発行ができない(`product()` が `active` のみ取得) |
| `current_version` | TEXT | 将来の版管理用(現状の処理では未使用) |
| `max_installations` | INTEGER ≥1、既定1 | 製品ごとの登録上限。発行時にライセンスへコピーされる |
| `features` | TEXT(JSON配列)既定 `[]` | トークンの `feat` に入る利用可能機能 |
| `price_note` | TEXT | メモ。**書き込む処理なし** |
| `created_at` | INTEGER NOT NULL | 作成時刻 |

**製品行(初期データ)は、マイグレーションではなく `license-server/seed/0001_products.sql` で投入する**(`stock-assist-mobile` を 1 行。D1 に 1 回だけ実行する。手順は DEPLOYMENT_GUIDE.md)。製品を追加するときは、`id` を変えて行を足す。

### licenses(ライセンス)

| 列 | 型・制約 | 理由 |
|---|---|---|
| `id` | TEXT PK | 内部ID(16桁16進)。管理画面・イベントで使う |
| `product_id` | FK → products | 製品の対応。認証時に一致を確認 |
| `key_hash` | TEXT NOT NULL **UNIQUE** | `HMAC-SHA256(ペッパー, "key|正規化キー")`。平文は保存しない。UNIQUE でキー衝突を検出(発行時は最大5回引き直す) |
| `key_hint` | TEXT NOT NULL | キー末尾4文字。サポートでの照合用 |
| `status` | CHECK 5値 | `unused` / `active` / `suspended` / `revoked` / `refunded` |
| `max_installations` | INTEGER ≥1、既定1 | 有効な登録の上限(スロット数) |
| `purchase_reference` | TEXT | 購入の参照(note の注文番号など。個人情報は入れない) |
| `distribution_id` | TEXT | 配布ID。手入力の管理用メモで、購入者別ファイルの仕組みではない |
| `note` | TEXT | 管理メモ |
| `issued_at` | INTEGER NOT NULL | 発行時刻 |
| `revoked_at` | INTEGER | 無効化・返金の時刻(restore で NULL に戻る) |

索引: `ix_licenses_product(product_id, status)`(製品別・状態別の集計)/ `ix_licenses_purchase(purchase_reference)`(購入参照での検索。ただし管理画面の検索は `LIKE '%…%'` のため、この索引は使われない可能性が高い)。

### installations(インストール=端末環境の登録)

| 列 | 型・制約 | 理由 |
|---|---|---|
| `id` | TEXT PK | 内部ID |
| `license_id` | FK → licenses | 所属ライセンス |
| `installation_id` | TEXT NOT NULL | クライアントが生成する128bitの識別子 |
| `public_key` | TEXT NOT NULL | 公開鍵 JWK(x, y のみ)の JSON。署名検証に使う。**同じ installation_id でも公開鍵が違えば別環境として扱う**(文字列の完全一致で比較) |
| `slot` | INTEGER 既定0 | スロット番号(0 〜 max−1)。一意制約で上限を DB が保証するための仕掛け |
| `activated_at` | INTEGER NOT NULL | 登録時刻 |
| `last_verified_at` | INTEGER | 最終認証時刻(更新のたびに上書き。イベントは書かない)。管理画面の「本日の認証」(`authToday`)は、この列から数える |
| `released_at` | INTEGER | 解除時刻 |
| `status` | `active`/`released` CHECK | 有効か解除済みか |

制約・索引:
- **`ux_installations_slot` UNIQUE(license_id, slot) WHERE status='active'**: 同じライセンスで有効な登録は `max_installations` 個まで。max=1 なら1つだけ。同時に複数台が登録しようとしても DB が片方を拒否する(テストで確認)。部分索引なので、解除済み(`released`)の行は何件あってもよい。
- **`ux_installations_iid_active` UNIQUE(installation_id) WHERE status='active'**: 同じインストールIDが同時に複数ライセンスで有効にならない。認証時の `installation_id` での検索も、この索引で引ける。
- `ix_installations_license(license_id, status)`: ライセンスごとの有効数の取得。

### activation_events(監査・不正検知のイベント)

| 列 | 理由 |
|---|---|
| `id` INTEGER PK AUTOINCREMENT | 新しい順の取得に使う |
| `license_id`, `installation_id` | 対象(不明なら NULL。例: 無効なキー) |
| `event_type` | `activate` / `verify` / `refresh`(失敗時のみ)/ `release` / `reset_request` / `admin_issue` / `admin_revoke` / `admin_suspend` / `admin_restore` / `admin_refund` / `admin_reset` / `admin_reissue` / `admin_reset_reject` |
| `result` | `ok` または失敗の種別(`invalid_key`, `rate_limited`, `already_registered`, `signature_invalid` など)。**成功した verify/refresh は書かない**(D1 の書き込み回数を抑えるため) |
| `suspicious` | 0/1。不正の疑い(自動停止には使わない) |
| `ip_hash` | IP の HMAC。生のIPは保存しない |
| `detail` | 補足(管理操作では操作者のメール。発行・再発行・却下を含む。120字までに切り詰める) |
| `created_at` | 時刻 |

索引: `ix_events_created(created_at)` / `ix_events_susp(suspicious, created_at)` / `ix_events_license(license_id, created_at)` / `ix_events_ip(ip_hash, created_at)`(同一IPの直近の失敗数の判定)。

### reset_requests(登録解除の記録)

| 列 | 理由 |
|---|---|
| `id` TEXT PK、`license_id` FK、`requested_at`、`approved_at` | 申請・承認の時刻 |
| `status` CHECK 4値 | `pending`(利用者の申請)/ `approved`(管理者が解除)/ `rejected`(管理者が却下。`POST /api/v1/admin/resets/:id/reject`。このとき `approved_at` に処理時刻を入れる)/ `self`(利用者の自主解除。**30日のクールダウンの判定と、90日間の回数の確認に使う**) |
| `reason`, `contact` | 申請内容(500字・200字まで)。申請時は `reason` と `contact`(3文字以上)が必須(古い行や直接投入した行では `contact` が NULL の場合がある) |

索引 `ix_reset_license(license_id, status, requested_at)`。保留中の申請はライセンスごとに1件まで(コードで重複作成を避ける)。

### purchase_records(購入の記録)

`id` PK / `sales_channel` NOT NULL / `purchase_reference` NOT NULL / `product_id` FK / `license_id`(発行後に更新)/ `purchase_status`(`paid`/`refunded`/`cancelled`。`cancelled` は書き込む処理なし)/ `created_at`。
**`UNIQUE(sales_channel, purchase_reference)`** で同じ購入の二重発行を防ぐ(同じ参照でも販売チャネルが違えば別の購入)。

### challenges(ナンス)

`nonce` PK(128bit の16進)/ `installation_id` / `expires_at`(発行から120秒)。使用時に DELETE(署名の成否にかかわらず消費)。索引 `ix_challenges_exp(expires_at)`。期限切れは、使われなかった分が `cleanup()` まで残る。

### rate_limits(レート制限)

`k`(例 `ch:ip:<hash>`)/ `window_start` / `count`。PK `(k, window_start)` の固定窓で、先に `SELECT count` で読み、上限未満のときだけ `ON CONFLICT DO UPDATE SET count = count+1`(上限に達していたら書かない)。索引 `ix_rate_window(window_start)` があるため、`cleanup()` の `DELETE … WHERE window_start < ?`(1日より古い行の削除)は全表走査にならない(INFRA_COST_REPORT.md)。

## 2. 状態遷移

### 2.1 licenses.status

```mermaid
stateDiagram-v2
  [*] --> unused: 発行
  unused --> active: activate 成功
  active --> unused: 自主解除 / 管理者 reset / reissue
  unused --> suspended: 管理者 suspend
  active --> suspended: 管理者 suspend
  suspended --> unused: restore(有効な登録なし)
  suspended --> active: restore(有効な登録あり)
  unused --> revoked: 管理者 revoke
  active --> revoked: 管理者 revoke
  suspended --> revoked: 管理者 revoke
  revoked --> unused: restore(有効な登録なし)
  revoked --> active: restore(有効な登録あり)
  unused --> refunded: 管理者 refund
  active --> refunded: 管理者 refund
  suspended --> refunded: 管理者 refund
  revoked --> refunded: 管理者 refund
  refunded --> revoked: 管理者 revoke(コード上は可能)
```

- `suspended` / `revoked` / `refunded` では `activate` / `verify` / `refresh` / `release` がすべて 403 `license_disabled`。
- `refunded` からの `restore` は 409(再発行で対応)。コード上は `refunded` → `suspended` / `revoked` への管理操作を妨げる検査はない(任意の状態から任意の状態へ)。
- 停止中のライセンスに `reset` / `reissue` を行っても `suspended` のまま(`active` のときだけ `unused` に戻すため)。

### 2.2 installations.status

```mermaid
stateDiagram-v2
  [*] --> active: activate(空きスロットに INSERT)
  active --> released: 自主解除 / 管理者 reset / reissue
  active --> [*]: 登録の最中に停止された場合は DELETE(取り消し)
  released --> [*]: 履歴として残る(再び active にはならない)
```

同じ端末が再登録するときは新しい行ができる(解除済みの行は部分索引の対象外)。

## 3. 管理者向けのクエリ例

`wrangler d1 execute` などで実行する想定。**本番での実行手順は未検証**。管理画面からは `?q=` で検索できる。

```sql
-- 購入参照から探す(管理画面の q と同等。部分一致)
SELECT id, key_hint, status, purchase_reference, datetime(issued_at/1000,'unixepoch','+9 hours') AS issued_jst
FROM licenses WHERE purchase_reference LIKE '%note-1001%';

-- 販売チャネル+購入参照で正確に探し、ライセンスと突き合わせる
SELECT p.sales_channel, p.purchase_reference, p.purchase_status, l.id, l.key_hint, l.status
FROM purchase_records p LEFT JOIN licenses l ON l.id = p.license_id
WHERE p.sales_channel = 'note' AND p.purchase_reference = 'note-1001';

-- キー末尾4文字(サポートでの照合)
SELECT id, status, purchase_reference FROM licenses WHERE key_hint = 'ABCD';

-- あるライセンスの有効な登録と最終認証
SELECT installation_id, slot, datetime(last_verified_at/1000,'unixepoch','+9 hours') AS last_jst
FROM installations WHERE license_id = :id AND status = 'active';

-- 不正の疑い(直近7日)
SELECT datetime(created_at/1000,'unixepoch','+9 hours') AS at_jst, event_type, result, license_id, detail
FROM activation_events WHERE suspicious = 1 AND created_at >= (strftime('%s','now') - 7*86400) * 1000
ORDER BY id DESC LIMIT 100;

-- 保留中の機種変更申請
SELECT r.id, l.key_hint, r.reason, r.contact, datetime(r.requested_at/1000,'unixepoch','+9 hours') AS at_jst
FROM reset_requests r JOIN licenses l ON l.id = r.license_id WHERE r.status = 'pending';

-- 7日以上、認証が更新されていない有効な登録(利用停止・端末の不具合の確認)
SELECT license_id, installation_id, datetime(last_verified_at/1000,'unixepoch','+9 hours') AS last_jst
FROM installations WHERE status = 'active' AND last_verified_at < (strftime('%s','now') - 7*86400) * 1000;

-- 発行後30日以上、一度も認証されていないライセンス
SELECT id, key_hint, purchase_reference FROM licenses
WHERE status = 'unused' AND issued_at < (strftime('%s','now') - 30*86400) * 1000
  AND id NOT IN (SELECT license_id FROM installations);
```

保守用の削除クエリ(未実装の自動化。INFRA_COST_REPORT.md の保持期間)は同書を参照。管理操作は、可能な限り管理画面(`/admin`)から行い、直接の UPDATE で `status` を変えない(イベントが残らない)。
