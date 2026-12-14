-- X 監視(@mimi_mello_)の見た投稿。同じ投稿IDは1回だけ(重複を、DBの一意制約で防ぐ)。
CREATE TABLE IF NOT EXISTS xwatch_log (
  tweet_id   TEXT PRIMARY KEY,
  seen_at    TEXT NOT NULL,
  created_at TEXT,
  decision   TEXT NOT NULL,   -- posted / planned / discarded:<理由> / failed
  bank_id    TEXT,
  detail     TEXT
);
