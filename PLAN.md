# Stock Assist 開発計画 (PLAN.md)

最終更新: 2026-12-02 / 凡例: [x] 完了(自動テストで確認) / [~] 一部 / [ ] 未着手 / [!] 実機・外部サービス・許諾が必要(未確認)
再開時は先に `RESUME.md` を読む。`n**ここからの進め方(noteで販売できる状態まで)は `docs/NEXT_STEPS.md`(STEP 1〜12)。**

## 方針
- PC版(Chrome拡張)とモバイル版(.user.js)の両方を作る。**優先は iPhone → Android**。共通ロジックは `src/core` / `src/adapters`。
- Mellojoy の利用規約はクロール/スクレイピングを禁止し、自動化の許諾が無い → **本番では自動監視・自動カート・自動チェックアウトは無効**。通知・カウントダウン・表示補助のみ。自動フローは内蔵の模擬ストアのみ。
- 決済確定は常にユーザー。CAPTCHA・順番待ち・数量制限・アクセス制限は回避しない。
- ライセンス認証(1ライセンス=1インストール)を追加。クライアントは改変され得るため、完全なコピー防止は目標にしない(正直に報告する)。
- 実機未確認の機能は「確認済み」と書かない。

## 状況
### モバイル版 (.user.js)
- [x] STEP 0 技術調査 → `docs/RESEARCH.md`(note規約・Android・iOS Safari の多くは**未確認**と明記)
- [x] STEP 1 PoC(パネル・カウントダウン・保存・音)— **iPhone実機で確認済みなのは「パネルの表示」のみ**
- [x] STEP 2 ビルド(単一 .user.js、開発用/販売用、難読化)
- [x] STEP 3 模擬ストア(アプリ内。iframe + 仮想ホスト。9シナリオ)
- [x] STEP 4〜6 共通ロジック・モバイルUI(メイン/設定/ログ/使い方/チュートリアル/デモ)・模擬購入フロー(正常系・異常系)
- [x] STEP 7 性能計測(模擬環境100回。100/100成功、検知→チェックアウト到達 最大262ms(最新。環境により最大42〜262msと変動))→ `release/BENCHMARK_REPORT.md`
- [!] STEP 8 iPhone実機検証 — 検証用スクリプト `StockAssist-LicenseCheck.user.js` と `docs/POC_DEVICE_CHECKLIST.md` を用意。**結果待ち**
- [~] STEP 9 対象サイト対応 — 本番は通知・表示補助のみ。`MellojoyAdapter` の画面解析は一般的なShopify構造の推定で**実サイト未検証**。運営者の許諾は**未取得**
- [x] STEP 10 セキュリティ(静的スキャン24項目・依存の確認)→ `SECURITY_REPORT.md`
- [~] STEP 11 販売パッケージ — 文書・PDF・ZIPのスクリプトは用意。**販売可能なZIPは、認証サーバー設置後の本番ビルドでのみ作れる**(体裁確認用 `--review-only` のみ)
- [ ] STEP 12 note販売 — 記事の下書きあり。**価格・公開はユーザーの判断。noteの規約は未確認**
### ライセンス認証
- [x] 認証サーバー(Workers + D1向け): 発行・初回認証・チャレンジ署名・更新・解除・申請・管理API
- [x] クライアント認証・アプリ統合・事前更新(販売開始の直前・購入フロー中は通信しない)
- [x] 管理画面(Workerから配信、Cloudflare Access保護。Accessの設定は**未実施**)
- [x] 難読化ビルド・難読化ビルドでのE2E
- [!] Cloudflareへのデプロイ・Access設定・本番URLでの確認(アカウント作成・デプロイ・有料プランは**事前承認が必要**。未実施)
- [!] 実機でのストレージ・非抽出鍵・通信・iCloud複製の確認(未実施)
### PC版 Chrome拡張
- [x] 実装済み(MV3・サイドパネル・通知・ログ・模擬EC)。ライセンス認証は**未対応**
- [x] 単体・E2E(13件)合格

## テスト・報告書
`TEST_REPORT.md` / `SECURITY_REPORT.md` / `release/BENCHMARK_REPORT.md` / `docs/LICENSE_TEST_REPORT.md` / `docs/POC_DEVICE_CHECKLIST.md`
