# Stock Assist 開発計画 (PLAN.md)

最終更新: 2026-12-02 / 凡例: [ ] 未着手 / [~] 進行中 / [x] 完了(検証済み) / [!] ブロック中

## 環境状況 (2026-12-02 確認)
- Windows 11 / PowerShell 5.1
- Node.js: **未インストール** / npm: **未インストール** / Git: **未インストール**
- winget: 利用可 / Python: WindowsApps のスタブのみ(未確認)
- Chrome: インストール済 (C:\Program Files\Google\Chrome\Application\chrome.exe)
- 空き容量: 約 164GB
- macOS 環境: なし → Mac 実機での動作は**未検証**になる

## ブロッカー
- [!] Node.js LTS / Git の導入にはダウンロードが必要。ユーザー承認待ち。
  承認が出るまでは、ダウンロードを伴わない作業(文書・設計・ソース記述)を進める。

## 方針(規約調査を踏まえた確定事項)
- Mellojoy 利用規約 Section 12(i) はクロール/スクレイピングを禁止、明示的な自動化許諾なし
  → **Mellojoy への継続アクセス・自動監視・自動カート/チェックアウトは本番で無効**。
  → 実店舗ではユーザーが手動で開いたページ上での「表示補助・通知・手動購入の支援」までに限定。
- 自動カート追加/チェックアウトは MockStoreAdapter のみ(デモモード)。
- 決済確定は常にユーザー手動。CAPTCHA/順番待ち/数量制限/アクセス制限は回避しない。

## 作業項目
### STEP 0 事前調査 → docs/research.md
- [x] Mellojoy 利用規約確認 (2026-12-02)
- [ ] Shopify 公式ドキュメント確認
- [ ] Chrome 拡張 MV3 / sidePanel / alarms / notifications の最新仕様確認
- [ ] note ファイル販売仕様確認
- [ ] 外部ライブラリのライセンス確認(依存確定後)

### STEP 1 開発環境構築
- [!] Node.js LTS / Git 導入(承認待ち)
- [ ] git init / TypeScript / Vite / MV3 manifest / Vitest / Playwright / build コマンド

### STEP 2 模擬ECサイト (mock-store/)
- [ ] 一覧/詳細/在庫切れ/在庫あり/カート/チェックアウト/順番待ち/模擬決済
- [ ] 設定可能項目: 在庫復活時刻・数量・価格・販売終了・順番待ち・サーバーエラー・遅延・認証画面・数量制限・構造変化

### STEP 3 拡張基本機能
- [ ] サイドパネル3タブ / 設定保存 / 商品登録 / スケジューラー / カウントダウン / 通知 / 状態管理 / ログ

### STEP 4 購入フロー (模擬サイト限定)
- [ ] 在庫検知→商品確認→カート→チェックアウト→順番待ち→決済画面(ユーザー決済)
- [ ] 価格上限超過/数量制限/商品不一致/予期せぬ遷移で停止、二重処理防止

### STEP 5 性能計測 (T0〜T5, 100回以上) → release/BENCHMARK_REPORT.md
### STEP 6 実店舗向け許可済み機能の対応表 (規約適合)
### STEP 7 自動テスト → docs/test-report.md
### STEP 8 セキュリティレビュー (権限最小化・npm audit)
### STEP 9 販売用ビルド StockAssist-v1.0.0.zip (50MB以内, Node不要)
### STEP 10 販売資料(INSTALL/USER_GUIDE/FAQ/LICENSE/PRIVACY/CHANGELOG/note_article/screenshots)

## 予定ディレクトリ
src/{background,content,sidepanel,adapters,core,notifications,storage,types,utils} / tests/{unit,e2e} / mock-store / docs / scripts / release
