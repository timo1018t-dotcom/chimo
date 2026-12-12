-- Ticket Assist Mobile の製品行(将来用。同じ認証サーバーを共有する)。
-- status = 'inactive' のため、製品が完成して有効にするまで、認証は受け付けられない。
-- 有効にするとき: UPDATE products SET status = 'active' WHERE id = 'ticket-assist-mobile';
--   npx wrangler d1 execute DB --remote --config license-server/wrangler.toml --file=license-server/seed/0002_products_ticket_assist.sql
-- 製品ごとに、価格・登録可能数・機能を別に設定できる。トークンには製品IDが入り、クライアントは自分の製品IDと一致しないトークンを受け付けない
-- (Stock Assist のライセンスで Ticket Assist は使えない)。
INSERT INTO products (id, name, status, current_version, max_installations, features, created_at)
VALUES ('ticket-assist-mobile', 'Ticket Assist Mobile', 'inactive', '0.0.0', 1, '["assist"]', CAST(strftime('%s','now') AS INTEGER) * 1000);
