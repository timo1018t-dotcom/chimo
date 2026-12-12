-- promo-bot D1 スキーマ(0001)。製品・プラットフォームをまたいで使える。
CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 投稿ログ。1つの「投稿枠(slot_key)」につき1行だけ(重複投稿を、DBの一意制約で防ぐ)。
CREATE TABLE IF NOT EXISTS post_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,                       -- ISO8601(UTC)
  product_id TEXT NOT NULL,
  platform   TEXT NOT NULL CHECK (platform IN ('threads','x')),
  bank_id    TEXT NOT NULL,                       -- 投稿バンクの文面ID(スキップ時は '-')
  slot_key   TEXT NOT NULL,                       -- 例: 2026-12-04#0(日本時間の日付#枠番号)
  mode       TEXT NOT NULL CHECK (mode IN ('dry_run','live')),
  status     TEXT NOT NULL CHECK (status IN ('planned','posting','posted','failed','skipped')),
  remote_id  TEXT,                                -- 投稿ID(実投稿のときだけ)
  text       TEXT,                               -- 実際に投稿した(する予定の)文面
  detail     TEXT                                 -- 理由・エラー(秘密の値は入れない)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_post_slot ON post_log (product_id, platform, slot_key, mode);
CREATE INDEX IF NOT EXISTS idx_post_hist ON post_log (product_id, platform, mode, status, created_at);

-- 出来事のログ(停止・トークン更新・設定の問題)
CREATE TABLE IF NOT EXISTS event_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  level      TEXT NOT NULL CHECK (level IN ('info','warn','error')),
  kind       TEXT NOT NULL,
  detail     TEXT
);
