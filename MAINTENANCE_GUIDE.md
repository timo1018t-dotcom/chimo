# 保守ガイド

最終更新: 2026-12-02 / 読者: 保守担当の開発者。設計は [ARCHITECTURE.md](ARCHITECTURE.md)、出荷前の確認は [RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md) を参照。

## 1. 原則

- 実店舗(Mellojoy)の自動化は無効のまま。保守で `OPERATOR_PERMISSION` を変えない(運営者の書面許諾が先)。
- 店舗側の調査は**所有者が自分のブラウザで行う**。開発者や CI がサイトを自動取得・クロールしない(規約 Section 12(i))。
- 読み取れないときは推測せず `stock: 'unknown'`(= 確認が必要)にする。「在庫あり」の誤通知より、通知しない方が安全。
- 実機で確認していないことを「動作確認済み」と書かない。

## 2. 店舗の DOM が変わったときの対応

### 2.1 症状

- パネルに「ユーザー操作待ち」と表示され、「確認が必要です」の通知が出る(`needs_check`)。ページの在庫表示を読み取れていない状態。
- 反対に、常に「在庫なし」のまま変わらない・価格が表示されない(価格上限が効かない)。
- 購入者から「在庫が出ているのに通知されない」という連絡が来る。

### 2.2 切り分けと修正

1. 所有者が、自分のブラウザで対象の商品ページを開き、在庫ありの状態と売り切れの状態の HTML 構造(購入ボタン、フォーム、価格のメタ情報)を確認する。対象は `src/adapters/mellojoy.ts` の `parse()` が見ているもの:
   - `form[action*="/cart/add"]` 内の `button[type="submit"]`、`button[name="add"]`、`input[type="submit"]`
   - ボタンの `disabled` と文言(`SOLD_OUT` 正規表現: sold out / 売り切れ / 在庫切れ など)
   - `meta[property="og:price:amount"]`、`meta[property="product:price:amount"]`
   - `h1`、URL の `/products/<handle>`(言語の接頭辞は許容)
2. `parse()` を修正する。**判断に迷うときは `stock: 'unknown'` を返す**。
3. `tests/unit/controller.test.ts` の「real-shop adapter」に、新しい構造に対応する固定データのテストを足す(読めない構造が `needs_check` になることのテストは残す)。
4. `npm test` と、モバイル E2E を実行する。
5. バージョンを上げて販売用ビルドを作り直し、購入者へ配布する(3章)。`CHANGELOG`(`src/mobile/ui/app.ts`)も更新する。
6. 実機での再確認項目を [RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md) に従って行う。

**現状**: セレクタは Shopify の一般的な構造からの推定で、実サイトでは一度も確認されていません。最初の保守作業は、この初回確認です(【未確認】のまま出荷しない、または「実店舗の在庫表示の自動読み取りは動作未確認」と明示する)。

### 2.3 安全装置は外さない

構造が変わった状態で自動化を有効にしていた場合でも、`decide()` は読み取り不能なら停止・確認要求にします(模擬ストアの「構造が変わった」シナリオで確認済み)。修正のために `decide()` の停止条件を緩めない。

## 3. 購入者への更新配布

方式は**ファイル差し替え**です(自動更新サーバー・`@updateURL` はなし)。note の記事経由で新しい `.user.js` を配布し、購入者が Userscripts のフォルダ内の古いファイルと入れ替えます(使い方画面の「更新手順」に記載)。

### 3.1 手順(開発側)

1. `package.json` の `version` を上げる(`@version` と `__VERSION__` に反映される)。
2. `CHANGELOG`(`src/mobile/ui/app.ts`)と、購入者向けの更新履歴(`release-src` の原稿)を更新する。
3. 販売用ビルド(`npm run build:release`。環境変数は RELEASE_CHECKLIST の F)。
4. 成果物を確認する(7章)。ZIP を作り、note の記事と購入者向け案内を更新する。
5. **ファイル名は `StockAssist-Mobile.user.js` のまま、`@name` と `@namespace`(`stock-assist`)も変えない**。変えると別のスクリプトとして扱われ、保存データを引き継げない可能性がある(Userscripts での挙動は【未確認】)。

### 3.2 保存データの移行(GM ストレージ)

- 仕組み: `src/mobile/runtime/migrate.ts`。保存された `schema` が `CURRENT_SCHEMA`(現在 1)より小さければ、段階的に移行します。起動のたびに呼ばれます。
- 新しい保存形式を足す手順:
  1. `CURRENT_SCHEMA` を 1 つ上げる。
  2. `if (from < 2) { … }` のブロックを足す。**冪等**にし、ユーザーのデータを消さない(既存キーがある場合は上書きしない)。
  3. 移行のテストを `tests/mobile/app.spec.ts` の「旧PoC版の設定を引き継ぐ」と同じ形で足す。
  4. 各 E2E の初期データ(`schema: 1`)を新しい値に合わせる(`app.spec.ts`、`license.spec.ts`、`bench.spec.ts`)。
- 注意: 保存された `schema` が現行より**大きい**場合(古い版へ戻した場合)の処理はなく、そのまま通過します。ダウングレードは想定していません。
- 注意: 保存キーは接頭辞 `stock-assist:` 付きです。キー名を変える場合は移行が必須です。
- 実機の Userscripts では、外部編集後は popup を開くまで反映されない、iCloud 同期が遅れる、といった挙動が README に記載されています(`docs/RESEARCH.md`)。ファイルの二重化(古い版と新しい版が同居)は実機で未確認のため、購入者向けの更新手順に「古いファイルを削除する」ことを明記する。

## 4. 依存関係の更新と `npm audit`

- すべて devDependencies です(ランタイム依存はなし)。ただしビルド時に `vite`(ヘルパーコード)と `javascript-obfuscator`(文字列配列の復号処理)の出力が販売ファイルに入るため、ビルドツールの更新は成果物に影響します。
- 手順:
  1. `npm audit` を実行し、結果を記録する。**本書の作成時点では未実施**(結果は【未確認】)。
  2. 更新は 1 つずつ行い、毎回 `npm run typecheck`、`npm test`、`npm run build:mobile` + `npm run test:mobile`、PC 拡張の `npm run build` + `npm run test:e2e` を実行する。
  3. `vite`、`typescript`、`vitest`、`@playwright/test`、`wrangler` はメジャーバージョンが変わると挙動が変わり得る。変更は成果物の差分(`@grant` ヘッダー、ファイルサイズ、文字列検索)も確認する。
  4. `license-server/wrangler.toml` の `compatibility_date`(`2025-09-01`)は、更新時にローカル workerd スモークで確認してから変える。
  5. Playwright を更新したら Chromium の取得先(`STOCK_ASSIST_CHROMIUM`)も確認する。
- 修正を適用しても動作確認できないもの(Safari 固有など)は、「未確認」として記録に残す。

## 5. ライセンスキー・鍵のローテーション

正式な手順は [docs/DEPLOYMENT_GUIDE.md](docs/DEPLOYMENT_GUIDE.md)(鍵の入れ替え)、[docs/INCIDENT_RESPONSE_GUIDE.md](docs/INCIDENT_RESPONSE_GUIDE.md)(漏えい時)、[docs/ADMIN_GUIDE.md](docs/ADMIN_GUIDE.md)(管理画面の操作)、[docs/DEVICE_CHANGE_GUIDE.md](docs/DEVICE_CHANGE_GUIDE.md)(機種変更)を参照してください。ここでは**コードから読み取れる制約**だけを書きます。

| 対象 | 操作 | 影響・制約 |
|---|---|---|
| 個別のライセンスキー(`SAM-…`) | 管理画面/管理 API の `reissue`(再発行) | 旧キーは使えなくなり、新キーで登録できる(`server.test.ts` に「再発行」のテストあり)。停止・無効・返金・再開は `suspend`/`revoke`/`refund`/`restore`。停止・無効は、端末が次に更新したとき(トークン発行から 6 時間以上 + 30 分ごとの確認、または次回起動時)に反映されるため、**最大で約 6.5 時間**かかる。オフラインのままの端末は、トークンの期限(最大 24 時間)まで使える。停止中の端末は 10 分おきに更新を試みるので、`restore` すると再認証なしで自動復帰する |
| 端末の登録 | 購入者の「機種変更」(自主解除。30 日に 1 回)/紛失申請(連絡先必須)→管理者の `reset`(登録を解除)または `reject`(却下) | 解除後、旧端末は更新時に利用停止になり、新しい環境として再認証が必要 |
| 署名鍵(`SIGNING_KEY_JWK`) | `node scripts/license-keys.mjs <新しい出力先> --signing-only`(**署名鍵だけを作り、`pepper.txt` は作らない**。出力先に既に鍵があると中止する)→ `SIGNING_KEY_JWK` だけ `wrangler secret put` → 公開鍵を入れて再ビルド。`npm run license:keys` は `pepper.txt` も新しく作るので、署名鍵の交換には使わない。**サーバーの `PEPPER` は変えない**(DEPLOYMENT_GUIDE の該当章を参照) | **段階的な切り替えは未対応**(トークンに鍵 ID がなく、販売ファイルは公開鍵を 1 つだけ埋め込む)。新しい鍵に替えると、旧ビルドは新しいトークンを検証できない。全購入者へ新ビルドの配布が必要で、旧ビルドの利用者は認証できなくなる |
| ペッパー(`PEPPER`) | — | キーは HMAC(ペッパー, キー)で保存し平文を持たないため、**変更すると全キーが照合できなくなり、全ライセンスの再発行が必要**。通常はローテーションしない。判断基準は [docs/INCIDENT_RESPONSE_GUIDE.md](docs/INCIDENT_RESPONSE_GUIDE.md) の pepper の章 |
| Cloudflare Access | `ACCESS_TEAM_DOMAIN`、`ACCESS_AUD`(`wrangler.toml` の `[vars]`) | 未設定だと管理画面は誰も開けない(安全側) |

- `license-secrets/` には開発用の鍵が入っています。**販売用の鍵は別に生成し**、秘密鍵とペッパーを Git・販売ファイル・チャットに載せない。
- このフォルダは Git 管理下にありません(リポジトリ未初期化)。`.gitignore` は用意済みですが、Git を使い始める前にコミット対象に含まれないことを確認する。

## 6. 既知の制限

1. 実機(iPhone)で確認できているのは PoC パネルの表示のみ。音・Wake Lock・端末通知・バックグラウンド・GM ストレージ・Userscripts からの通信・IndexedDB の鍵保管・iCloud 二重化は【未確認】。
2. `MellojoyAdapter` のセレクタは未検証。実店舗では自動化が無効で、通知と表示補助のみ。
3. ページが閉じている・Safari が背面・画面ロック中は動作を保証できない。警告を出すのみ(FR-08)。ページを自動で再読み込みしないため、実店舗の在庫変化は、ユーザーが開いているページ上で表示が変わったときにしか検知できない。
4. モバイルのアラームはメモリ上。ページの再読み込みで再作成される(`restore()`)。
5. 複数タブで同時に動かすと、保存データが後勝ちになる可能性がある(`kvArea` のキャッシュは画面が見えたときだけ無効化)。
6. Android は未検証(Userscripts は iOS/macOS 専用)。
7. モバイルに設定・ログのエクスポート画面、曜日の編集欄がない。
8. 更新は手動のファイル差し替え。署名鍵の段階的ローテーションは未対応。
9. ライセンス機構は抑止策。鍵(JWK)を GM ストレージに保存する代替方式や、鍵の丸ごとの複製では同一環境として認証できてしまう(`client.test.ts` に限界として記録)。難読化も完全なコピー防止ではない。
10. 性能値は模擬環境のみ。実機・実店舗は未測定。
11. PC 拡張の E2E に間欠失敗が 1 回あり、原因は未特定。PC 版にはライセンス認証がない。
12. Playwright のモバイル E2E は Chromium のエミュレーションで、WebKit ではない。
13. 規約は 2026-12-02 時点の確認。規約の変更は利用者の責任で確認する(Section 19)。note の規約は取得できず未確認。

## 7. テスト戦略とリリース前の実行

| 層 | 内容 | コマンド | 保証できること / できないこと |
|---|---|---|---|
| 単体 | `decide()`、スケジューラ、検証、ログ、Service、Controller、ライセンスのクライアント/サーバー | `npm test` | ロジックの正しさ。実機・実サイトは対象外 |
| モバイル E2E | パネル UI、設定の保存、デモ全シナリオ、ライセンスの一連(2 台の端末環境を含む) | `npm run test:mobile` | iPhone 相当の画面の Chromium 上での動作。Safari 固有の挙動は対象外 |
| PC E2E | 拡張機能の購入フロー(模擬サイト) | `npm run test:e2e` | 間欠失敗あり |
| 性能計測 | 模擬環境で 100 回 | `npm run bench` | 模擬環境の数値のみ |
| workerd スモーク | 本物の Workers 実行環境(ローカル)でのライセンスサーバー | README の 3 章 | 本番デプロイ後の確認には使えない |
| 実機 | iPhone での手動確認 | `docs/POC_DEVICE_CHECKLIST.md`、`licensecheck` スクリプト | これだけが実機の根拠になる |

### リリース前の実行順(PowerShell)

```powershell
npm run typecheck
npm test
npm run build
npm run test:e2e                                           # 失敗したら 2 回目も実行し、ログを残す(原因未特定の間欠失敗がある)
npm run build:mobile                                       # 検証用5種(release --dev / --devlic、poc、poc --dev、licensecheck --dev)
$env:LICENSE_API_URL = 'https://<認証サーバー>'            # 販売用ビルド(値は所有者が決める)
$env:LICENSE_PUBLIC_JWK_FILE = '<公開鍵ファイル>'
npm run build:release
npm run test:mobile
npm run bench                                              # 性能値を更新する場合のみ
npm run security:scan                                      # 販売用ビルドの静的チェック(release/security-scan.json)
npm run pdf                                                # 購入者向け PDF(release-src/out/)
npm run package:mobile                                     # 販売用 ZIP(release/StockAssist-Mobile-v<version>.zip)
```

実機で認証の前提(保存・鍵・通信)を確かめるときは、`node scripts/build-mobile.mjs licensecheck`(本番ホスト限定の `StockAssist-LicenseCheck.user.js`)を所有者が iPhone に入れて使います(販売物ではありません。実機の結果はまだありません【未確認】)。

販売用ビルドの成果物は、次を確認します(`dist-mobile\StockAssist-Mobile.user.js`)。

```powershell
Select-String -Path dist-mobile\StockAssist-Mobile.user.js -Pattern '__stockAssist','__SA_LICENSE__','localhost','127.0.0.1' -SimpleMatch   # ヘッダー以外に出ないこと
Get-Content dist-mobile\StockAssist-Mobile.user.js -TotalCount 24 | Select-String '@'                                                       # @match は本番ホストのみ。@connect は認証サーバー
```

- 難読化後の成果物は文字列が符号化される(`stringArrayEncoding: base64`)ため、上の検索では「含まれていない」ことを確認できません。同じ環境変数で `node scripts/build-mobile.mjs release --no-obfuscate` を実行し、**難読化前の成果物**で検索する(`__DEV__` はビルド時の定数なので、難読化の有無で含まれる内容は変わらない)。さらに `LICENSE_APP_FILE` を指定して `license.spec.ts` を `.obf` 版で実行し、難読化後も動くことを確認する。
- `--no-obfuscate` のファイルは販売用と同名で上書きされるため、確認後に必ず通常の販売用ビルドを作り直してから ZIP にする。
- `dist-mobile` 内には、検証用ビルド(`.dev`/`.devlic`)が同居します。**配布 ZIP にはこれらを入れない**。
- 過去のビルドが残っているので、リリースの都度すべて作り直す(README の「既知の不整合」を参照)。
