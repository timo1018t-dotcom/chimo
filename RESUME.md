# 再開メモ (RESUME.md)

> **2026-12-02 に再開し、下の「3. 再開したらやること」の 1〜10 は実施済み(結果は TEST_REPORT.md・PLAN.md・SECURITY_REPORT.md・docs/LICENSE_TEST_REPORT.md)。** 現在の状況は PLAN.md を見る。以下は中断時の記録として残す。残りは「4. ユーザー(所有者)にしかできないこと」と、最終報告の確認。

中断した日: 2026-12-02 / 中断の理由: ユーザーの指示(「一旦停止」=中断。合図があれば再開)
このファイルを読めば、続きから再開できます。実行中のバックグラウンド処理(エージェント・wrangler・サーバー)はありません。Git のコミットは一度もしていません(ユーザーが断ったため。勝手に行わないこと)。

## 1. 最後に「全部合格」を確認した時点 (サーバー側の最後の修正より前)
| 対象 | 結果 |
|---|---|
| Vitest(単体 + ライセンス: サーバー・クライアント) | 175件 合格 |
| Playwright モバイル(アプリ・PoC・ライセンスE2E・実機検証スクリプト) | 54件 + 1件 合格 / 難読化したビルドでライセンスE2E 13件 合格 |
| PC版 Chrome 拡張 E2E(`demo-flow`) | 13件 × 3回連続 合格(以前1回だけ出た「順番待ち」の失敗は再現せず。原因は未特定) |
| 性能計測(模擬環境100回) | 100/100 成功。検知→チェックアウト到達 最大42ms(`release/BENCHMARK_REPORT.md`) |
| ローカルの Workers 実行環境(workerd)でのスモーク | 10/10 合格(`scripts/smoke-worker.mjs`) |
| 静的セキュリティスキャン | 24項目 合格(`release/security-scan.json`) |
| `npm audit --omit=dev` | 脆弱性 0(販売物に入る実行時の依存はなし) |
| `npm audit`(開発ツール) | 高 9件(`javascript-obfuscator` → minimatch/@vercel、`wrangler` → miniflare → ws)。ビルド・開発時のみで販売物には入らない |

## 2. その後に加えた修正 — **未検証(型チェックもテストも未実行)**
- `src/license/server/service.ts`: レート制限を「先に読み、上限なら書かない」に変更(D1の書き込み枠を守るため) / 申請の連絡先を必須化(3文字以上) / 発行・再発行・却下を監査イベントに記録 / `rejectReset()` 追加 / CSV を全件(最大5000)・日時を日本時間表記に
- `src/license/server/handler.ts`: 管理者のPOSTに同一オリジン確認(CSRF対策)を追加 / `POST /api/v1/admin/resets/:id/reject` を追加
- `license-server/migrations/0001_init.sql`: `rate_limits(window_start)` のインデックス追加

### これで壊れているはずのもの(再開したら最初に直す)
1. 管理APIのテスト(`tests/license/server.test.ts`)は、POST に `Origin` / `Sec-Fetch-Site` を付けていないため、新しいCSRF確認で **403 になる**。テストの `adm()` に `Origin: https://license.test` を付ける。未認証テストの期待(401)は、認証を先に確認する順序なので変わらない。
2. 同テストの `reset-request` は連絡先が `'x'`(1文字)で、新ルールでは 400 になる。3文字以上にする。クライアント側テスト・E2E は `me@example.test` 等で影響なし。
3. アプリの「端末が使えない場合の申請」フォーム(`src/mobile/ui/app.ts`)は、連絡先が任意の表示のまま。「必須」に直し、未入力のエラーを出す。
4. レート制限の意味が「上限件数まで許可、超えたら拒否(書かない)」に変わった。既存のレート制限テストは通る想定だが、要確認。

## 3. 再開したらやること(順番)
1. `npx tsc --noEmit` と `npx vitest run` で現状を確認し、上の「壊れているはずのもの」を直す。
2. **一時停止→再開で端末が拒否される問題(ドキュメント担当が発見)**: `src/license/client/client.ts` は `license_disabled` を受けると永久に「無効」扱いにし、再開後は新しい環境として再認証して `already_registered` になる。修正案: `license_disabled` のときは鍵・インストールIDを残し、10分おきに更新を再試行して、再開されたら自動で復帰する(`activate()` も同じ鍵で再試行)。テスト追加(停止→更新で無効→再開→更新で復帰)。
3. 管理画面(`src/license/server/adminPage.ts`)の「機種変更申請」タブに **却下ボタン**(`resets/:id/reject`)を追加し、テストを足す。
4. `src/license/server/access.ts`(Cloudflare Access のJWT検証)の **自動テストを追加**(正しいRS256 / aud違い / 期限切れ / iss違い / 署名不正 / alg=none / 未設定は拒否)。現状はテスト用の偽の検証関数でしか試していない。
5. `scripts/license-keys.mjs` に `--signing-only`(署名鍵だけ作り直し、`pepper.txt` を作らない)を追加。**ペッパーを変えると全ライセンスが無効になる**ため。
6. `package.json` の整理: 存在しない `scripts/package.mjs` を指す `package` を削除、`package:mobile`(`scripts/package-mobile.mjs`)・`pdf`(`scripts/make-pdf.mjs`)・`security:scan` を追加、`build:mobile` に `licensecheck --dev` と `poc --dev` を含める。`products` の初期データ用SQL(`license-server/seed/0001_products.sql`)を用意。
7. 全部をビルドし直して全テスト: `npm run build:mobile` → 販売用ビルド(環境変数は `scripts/build-mobile.mjs` の先頭コメント) → `node scripts/security-scan.mjs dist-mobile/StockAssist-Mobile.devlic.user.js dist-mobile/StockAssist-Mobile.user.js` → `npx vitest run` → `npx playwright test -c playwright.mobile.config.ts` → `npm run bench` → `node scripts/build.mjs && npx playwright test demo-flow` → ローカル workerd スモーク(手順は `scripts/smoke-worker.mjs` の先頭)。
   - 注意: `dist-mobile/StockAssist-Mobile.user.js` は、ライセンス前の古いものが残っている可能性がある。必ず作り直す。
8. 自分で書く報告書(まだ無い): `TEST_REPORT.md`、`SECURITY_REPORT.md`、`docs/LICENSE_TEST_REPORT.md`。材料は `test-results/*.json`、`release/security-scan.json`、`release/BENCHMARK_REPORT.md`、`npm audit` の結果(上の表)。
9. 販売資料: `node scripts/make-pdf.mjs`(`release-src/*.html` → PDF)→ `node scripts/package-mobile.mjs --review-only`(体裁確認用。販売可能な ZIP は、サーバー設置後の本番ビルドでのみ作れる)。
10. エージェントが書いた文書の**照合**(コードと食い違う記述の修正): `docs/LICENSE_*.md`・`API_SPECIFICATION.md`・`DATABASE_SCHEMA.md`・`INFRA_COST_REPORT.md`・各ガイド・`README.md` 等・`release-src/*`。連絡先必須、CSV全件、却下の追加、レート制限の変更を反映。テスト件数を実測値に更新。`PLAN.md` を現状に更新。
11. 最終報告(ユーザーの要求項目): 完成機能 / 未完成機能 / 1インストール制限の方式 / 実機テスト結果 / 不正再配布への耐性 / 突破され得る箇所 / インフラ費用 / note運用フロー / 管理画面の使い方 / 販売開始までの残作業。**完全な不正コピー防止ができたと読める書き方は禁止。**

## 4. ユーザー(所有者)にしかできないこと・承認が要ること
- iPhone 実機: 確認済みは「PoCのパネルが表示された」ことだけ。`StockAssist-LicenseCheck.user.js`(`dist-mobile/`。本番ドメインのみで動く版を `node scripts/build-mobile.mjs licensecheck` で作成)で、保存・非抽出鍵・IndexedDB・通信を実機確認する。診断欄のスクリーンショットを共有。
- Cloudflare: アカウント作成・デプロイ・有料プラン・Access の設定はすべて**事前承認が必要**(未実施)。Access 無料枠のユーザー数、カード要否は未確認。`docs/DEPLOYMENT_GUIDE.md` の手順に従う。
- note の規約(ZIP添付・容量・手数料・ツール販売の禁止事項)は取得できず**未確認**。次のURLをブラウザで確認: https://terms.help-note.com/hc/ja/articles/44943817565465 / https://note.com/terms/seller_creators / https://help-note.com/hc/ja
- Mellojoy 運営者の書面許諾(許諾が無いかぎり、本番での自動監視・自動カート・自動チェックアウトは無効のまま)。
- 法務: `release-src/利用許諾.txt`・`プライバシーポリシー.txt` はドラフト。公開前に専門家の確認が必要。
- 文書内の `【要記入: …】`(販売者名・連絡先・価格・返金方針・実機確認したiOS版・保存期間 など)。
- 販売ページの公開・価格の決定(ユーザーの最終判断)。

## 5. 既知の限界(隠さず報告すること)
- クライアント(.user.js)は改変され得る。難読化は補助にすぎない。抽出可能な鍵(GM保存の代替方式)を複製すると同一環境として2台で通る(テストで明示)。非抽出鍵(IndexedDB)でも、保管先は対象サイトのオリジンで、そのサイトのスクリプトが理論上使える。iCloud/バックアップでの複製可否は未検証。
- キーを知った第三者が、購入者より先に認証すると取られる。IndexedDBの鍵が消えると再認証は `already_registered` となり、解除申請が必要。
- トークンに `kid` が無く、署名鍵の交換には販売ファイルの再配布が必要。ペッパーは交換できない(交換すると全ライセンスの再発行が必要)。
- 日次リクエスト・D1の枠: 試算は `docs/INFRA_COST_REPORT.md`(前提つき)。1つのIPからの大量要求への耐性は限定的(分散攻撃は想定外)。
- `MellojoyAdapter` の画面解析は一般的な Shopify の構造からの推定で、実サイトでは未検証。
- PC版 Chrome 拡張にはライセンス認証が入っていない。
