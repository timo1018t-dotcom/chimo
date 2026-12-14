-- 投稿ごとの成果(測れたものだけ)。媒体(platform)ごとに、取得した最新の値を1行で持つ。測れない指標は NULL(欠測)。
CREATE TABLE IF NOT EXISTS post_metrics (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  fetched_at TEXT NOT NULL,
  platform   TEXT NOT NULL CHECK (platform IN ('threads','x')),
  remote_id  TEXT NOT NULL,
  bank_id    TEXT NOT NULL,
  angle      TEXT NOT NULL,
  views      REAL,
  likes      REAL,
  replies    REAL,
  reposts    REAL,
  quotes     REAL,
  clicks     REAL,
  source     TEXT NOT NULL                                -- 'threads_insights' / 'buffer_metrics'
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_post_metrics ON post_metrics (platform, remote_id, source);
