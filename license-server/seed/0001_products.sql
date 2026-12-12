-- 製品の初期データ。D1 に1回だけ投入する(docs/DEPLOYMENT_GUIDE.md)。
--   npx wrangler d1 execute DB --remote --config license-server/wrangler.toml --file=license-server/seed/0001_products.sql
-- 製品を追加するときは、id を変えて行を足す(価格・登録可能数・機能は製品ごとに設定できる)。
INSERT INTO products (id, name, status, current_version, max_installations, features, created_at)
VALUES ('stock-assist-mobile', 'Stock Assist Mobile', 'active', '1.0.0', 1, '["assist","demo"]', CAST(strftime('%s','now') AS INTEGER) * 1000);
