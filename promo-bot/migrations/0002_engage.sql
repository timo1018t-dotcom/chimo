-- 引用・返信(engage)のログ。1つの相手の投稿(target_id)につき、モードごとに1行だけ(同じ投稿への二重の引用・返信を、DBの一意制約で防ぐ)。
CREATE TABLE IF NOT EXISTS engage_log (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at    TEXT NOT NULL,
  product_id    TEXT NOT NULL,
  mode          TEXT NOT NULL CHECK (mode IN ('dry_run','live')),
  kind          TEXT NOT NULL CHECK (kind IN ('quote','reply')),
  target_id     TEXT NOT NULL,
  target_author TEXT,
  target_url    TEXT,
  text_id       TEXT,
  text          TEXT,
  status        TEXT NOT NULL CHECK (status IN ('planned','posting','posted','failed')),
  remote_id     TEXT,
  detail        TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_engage_target ON engage_log (product_id, mode, target_id);
CREATE INDEX IF NOT EXISTS idx_engage_hist ON engage_log (product_id, mode, created_at);
