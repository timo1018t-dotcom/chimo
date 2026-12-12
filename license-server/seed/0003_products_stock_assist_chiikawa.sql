-- Stock Assist Mobile(ちいかわマーケット版)の製品行。Mellojoy 版(stock-assist-mobile)とは別の製品として扱う。
-- status = 'inactive' のため、所有者が有効にするまで、認証は受け付けられない(このファイルを置いただけでは、本番は何も変わらない)。
--
-- 本番に登録する・有効にするのは、所有者の明示的な承認のあとだけ(docs/DEPLOYMENT_GUIDE.md)。
--   登録:     npx wrangler d1 execute DB --remote --config license-server/wrangler.toml --file=license-server/seed/0003_products_stock_assist_chiikawa.sql
--   有効化:   UPDATE products SET status = 'active' WHERE id = 'stock-assist-chiikawa';
-- トークンには製品IDが入り、クライアントは自分の製品IDと一致しないトークンを受け付けない
-- (Mellojoy 版のライセンスで、ちいかわマーケット版は使えない。逆も同じ)。
INSERT INTO products (id, name, status, current_version, max_installations, features, created_at)
VALUES ('stock-assist-chiikawa', 'Stock Assist Mobile(ちいかわマーケット版)', 'inactive', '1.0.0', 1, '["assist","demo"]', CAST(strftime('%s','now') AS INTEGER) * 1000);
