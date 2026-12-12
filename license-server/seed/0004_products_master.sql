-- マスターキー(所有者用)の製品行。この製品で発行したキーは、有効なすべての製品(Mellojoy 版・ちいかわマーケット版など)で使える。
-- 認証サーバーの「マスターキー対応」(src/license/server/service.ts の MASTER_PRODUCT_ID)をデプロイしたあとに入れる。
-- 入れる・デプロイするのは、所有者の明示的な承認のあとだけ(docs/DEPLOYMENT_GUIDE.md)。
--   登録:   npx wrangler d1 execute DB --remote --config license-server/wrangler.toml --file=license-server/seed/0004_products_master.sql
--   発行:   npm run license:issue -- --product master-all --note "所有者用マスターキー"   (キーはその画面に1回だけ出る。所有者が自分で実行する)
--   止める: UPDATE products SET status = 'inactive' WHERE id = 'master-all';   (マスターキーだけが使えなくなる)
-- 登録できる環境は5つまで(スクリプトごと・端末ごとに1つ使う。例: iPhone 1台に2つのスクリプトで2つ)。
-- features は空: トークンの機能は、使う側の製品のものが入る。
INSERT INTO products (id, name, status, current_version, max_installations, features, created_at)
VALUES ('master-all', 'マスターキー(全製品・所有者用)', 'active', NULL, 5, '[]', CAST(strftime('%s','now') AS INTEGER) * 1000);
