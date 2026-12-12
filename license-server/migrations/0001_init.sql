-- ライセンス認証サーバー: 初期スキーマ (Cloudflare D1 / SQLite)
-- 時刻はすべて epoch ミリ秒(UTC)。

CREATE TABLE products (
  id                TEXT PRIMARY KEY,
  name              TEXT NOT NULL,
  status            TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  current_version   TEXT,
  max_installations INTEGER NOT NULL DEFAULT 1 CHECK (max_installations >= 1),
  features          TEXT NOT NULL DEFAULT '[]',   -- JSON 配列: 利用可能機能
  price_note        TEXT,
  created_at        INTEGER NOT NULL
);

CREATE TABLE licenses (
  id                 TEXT PRIMARY KEY,
  product_id         TEXT NOT NULL REFERENCES products(id),
  key_hash           TEXT NOT NULL UNIQUE,         -- HMAC-SHA256(ペッパー, 正規化したキー)。平文は保存しない
  key_hint           TEXT NOT NULL,                -- キー末尾4文字(サポートでの照合用)
  status             TEXT NOT NULL CHECK (status IN ('unused','active','suspended','revoked','refunded')),
  max_installations  INTEGER NOT NULL DEFAULT 1 CHECK (max_installations >= 1),
  purchase_reference TEXT,
  distribution_id    TEXT,                         -- 配布ID(再配布の追跡用。個人情報は入れない)
  note               TEXT,
  issued_at          INTEGER NOT NULL,
  revoked_at         INTEGER
);
CREATE INDEX ix_licenses_product ON licenses(product_id, status);
CREATE INDEX ix_licenses_purchase ON licenses(purchase_reference);

CREATE TABLE installations (
  id               TEXT PRIMARY KEY,
  license_id       TEXT NOT NULL REFERENCES licenses(id),
  installation_id  TEXT NOT NULL,
  public_key       TEXT NOT NULL,                  -- JWK(JSON)
  slot             INTEGER NOT NULL DEFAULT 0,
  activated_at     INTEGER NOT NULL,
  last_verified_at INTEGER,
  released_at      INTEGER,
  status           TEXT NOT NULL CHECK (status IN ('active','released'))
);
-- 「同じライセンスで有効な登録は max_installations 個まで」を DB レベルで保証する。
-- スロット番号(0..max-1)を割り当て、有効なスロットの重複を禁止する。max=1 なら有効な登録は1つだけ。
CREATE UNIQUE INDEX ux_installations_slot ON installations(license_id, slot) WHERE status = 'active';
-- 同じインストールIDが同時に複数のライセンスで有効になることを禁止する。
CREATE UNIQUE INDEX ux_installations_iid_active ON installations(installation_id) WHERE status = 'active';
CREATE INDEX ix_installations_license ON installations(license_id, status);

CREATE TABLE activation_events (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  license_id      TEXT,
  installation_id TEXT,
  event_type      TEXT NOT NULL,
  result          TEXT NOT NULL,
  suspicious      INTEGER NOT NULL DEFAULT 0,
  ip_hash         TEXT,                            -- IP はハッシュ化して保存(生のIPは保存しない)
  detail          TEXT,
  created_at      INTEGER NOT NULL
);
CREATE INDEX ix_events_created ON activation_events(created_at);
CREATE INDEX ix_events_susp ON activation_events(suspicious, created_at);
CREATE INDEX ix_events_license ON activation_events(license_id, created_at);
CREATE INDEX ix_events_ip ON activation_events(ip_hash, created_at);

CREATE TABLE reset_requests (
  id           TEXT PRIMARY KEY,
  license_id   TEXT NOT NULL REFERENCES licenses(id),
  requested_at INTEGER NOT NULL,
  approved_at  INTEGER,
  status       TEXT NOT NULL CHECK (status IN ('pending','approved','rejected','self')),
  reason       TEXT,
  contact      TEXT
);
CREATE INDEX ix_reset_license ON reset_requests(license_id, status, requested_at);

CREATE TABLE purchase_records (
  id                 TEXT PRIMARY KEY,
  sales_channel      TEXT NOT NULL,
  purchase_reference TEXT NOT NULL,
  product_id         TEXT NOT NULL REFERENCES products(id),
  license_id         TEXT,
  purchase_status    TEXT NOT NULL DEFAULT 'paid' CHECK (purchase_status IN ('paid','refunded','cancelled')),
  created_at         INTEGER NOT NULL,
  UNIQUE (sales_channel, purchase_reference)       -- 購入情報の二重登録を防止
);

CREATE TABLE challenges (
  nonce           TEXT PRIMARY KEY,
  installation_id TEXT NOT NULL,
  expires_at      INTEGER NOT NULL
);
CREATE INDEX ix_challenges_exp ON challenges(expires_at);

CREATE TABLE rate_limits (
  k            TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  count        INTEGER NOT NULL,
  PRIMARY KEY (k, window_start)
);
-- 古い行の掃除(window_start での削除)が全件走査にならないように
CREATE INDEX ix_rate_window ON rate_limits(window_start);
