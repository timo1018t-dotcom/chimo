# Stock Assist Mobile(開発者向け README)

最終更新: 2026-12-02 / 対象: このリポジトリを保守・拡張する開発者

Stock Assist は、限定商品の販売開始を見逃さないための **非公式の購入支援ツール**です。最初の対象店舗は MellojoyJapan(Shopify)です。
本ツールは店舗とは無関係で、購入の成功は保証しません。決済の確定は常にユーザー自身が行います。

## 1. 配布形態

`src/core` と `src/adapters` を共有し、配布形態ごとのラッパーだけを分けています。

| 形態 | 実体 | 状況 |
|---|---|---|
| モバイル(優先) | 単一の `.user.js`。iPhone の Safari + Userscripts アプリ | 実装済み。実機では **PoC パネルの表示のみ確認**(ユーザー報告)。それ以外の実機動作は【未確認】 |
| PC | Chrome 拡張(Manifest V3、サイドパネル) | 実装済み。機能は凍結だが、core 共有のため保守対象。ライセンス認証は組み込まれていない |
| ライセンスサーバー | Cloudflare Workers + D1(`license-server/`、コードは `src/license/server`) | 実装済み。ローカル workerd で動作確認。本番デプロイは未実施 |

Android は **未検証**です。Userscripts アプリは iOS/macOS 専用で、Firefox + Violentmonkey/Tampermonkey で動くかは【未確認】(詳細は [docs/RESEARCH.md](docs/RESEARCH.md) の F)。

## 2. 最重要の前提(規約と安全方針)

- Mellojoy の利用規約(https://www.mellojoyjapan.com/pages/terms-of-service、2026-12-02 確認)は、クロール/スクレイピング(Section 12(i))とセキュリティ機能の回避(12(k))を禁止し、自動化の許諾記載がありません。
- そのため **実店舗では自動監視・自動カート・自動チェックアウトをすべて無効**にしています(`src/adapters/mellojoy.ts` の `OPERATOR_PERMISSION` がすべて `false`)。有効なのは、ユーザーが自分で開いたページでのカウントダウン・通知・表示補助だけです。
- 自動化フローは組み込みの模擬ストア(モバイル: `src/mobile/demo/mockStore.ts`、PC: `mock-store/`)でのみ実行・検証します。
- CAPTCHA・順番待ち・数量制限・アクセス制限は回避しません。不明な状態は安全側で停止します。
- 運営者の書面許諾が得られるまで、`OPERATOR_PERMISSION` を変更してはいけません(許諾後も許諾範囲の機能だけ)。
- `MellojoyAdapter` のセレクタは Shopify の一般的な構造からの推定で、**実サイトでは未検証**です。

## 3. クイックスタート

前提: Node.js と npm(開発は Node 26.14 / npm 11 で実施)。

```powershell
npm install
npm run typecheck      # 型チェック
npm test               # Vitest(tests/unit + tests/license)
npm run build          # PC 用 Chrome 拡張 -> dist/
npm run build:mobile   # モバイル検証ビルド -> dist-mobile/(下の注意を参照)
npm run test:mobile    # モバイル E2E(Playwright / Chromium)
```

### コマンド一覧

| コマンド | 内容 |
|---|---|
| `npm run build` | Chrome 拡張を `dist/` に出力(`scripts/build.mjs`、`--dev` でソースマップ付き) |
| `npm run build:mobile` | モバイルの**検証用**ビルド5種を作る: `release --dev`、`release --devlic`、`poc`、`poc --dev`、`licensecheck --dev`(販売用は含まない) |
| `npm run build:release` | **販売用ビルド**(ライセンス認証あり・難読化あり)。環境変数 `LICENSE_API_URL`、`LICENSE_PUBLIC_JWK_FILE` が必須(任意: `SUPPORT_CONTACT`、`PRODUCT_ID`、`DIST_ID`、引数 `--no-obfuscate`)。[RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md) の F |
| `npm run license:keys` | ライセンス署名鍵とペッパーを `license-secrets/` に生成(既に鍵があると中止)。**署名鍵だけを作り直す場合は `node scripts/license-keys.mjs <出力先> --signing-only`**(`pepper.txt` を作らない。ペッパーを変えると発行済みの全ライセンスが照合できなくなる) |
| `npm run package:mobile` | 販売用 ZIP を作る(`scripts/package-mobile.mjs`。事前に販売用ビルドと `npm run pdf`。体裁確認だけなら `-- --review-only`) |
| `npm run pdf` | `release-src/*.html` を PDF にする(`scripts/make-pdf.mjs`。出力は `release-src/out/`) |
| `npm run security:scan` | 販売用 `.user.js` の静的チェック(`scripts/security-scan.mjs`。結果は `release/security-scan.json`) |
| `npm test` | Vitest 単体・ライセンステスト |
| `npm run test:e2e` | PC 拡張の E2E(事前に `npm run build`) |
| `npm run test:mobile` | モバイルの E2E(事前に下記のビルド) |
| `npm run bench` | 性能計測(模擬ストアで購入フローを繰り返す。`release/` に結果を出力) |

### テストに必要なビルド成果物

`tests/mobile` と `tests/bench` は `dist-mobile/` の特定ファイルを読み込みます。`npm run build:mobile` で揃うのは検証用の5種で、販売用(`StockAssist-Mobile.user.js`)は環境変数付きの `npm run build:release` が別に必要です(`package.json` と各 spec を読んだ結果。全ビルドの再実行で確認したものではありません)。

| 必要なファイル | 作り方 | 使うテスト |
|---|---|---|
| `StockAssist-Mobile.dev.user.js` | `npm run build:mobile`(または `node scripts/build-mobile.mjs release --dev`) | `app.spec.ts`、`bench.spec.ts` |
| `StockAssist-Mobile.devlic.user.js` | `npm run build:mobile`(または `release --devlic`) | `license.spec.ts` |
| `StockAssist-Mobile.user.js`(販売用) | 環境変数付きで `npm run build:release` | `app.spec.ts` の「対象外ドメイン」 |
| `StockAssist-Mobile-PoC.dev.user.js` | `npm run build:mobile`(または `poc --dev`) | `poc.spec.ts` |
| `StockAssist-Mobile-PoC.user.js` | `npm run build:mobile`(または `poc`) | `poc.spec.ts` |
| `StockAssist-LicenseCheck.dev.user.js` | `npm run build:mobile`(または `licensecheck --dev`) | `licensecheck.spec.ts` |
| `StockAssist-LicenseCheck.user.js`(実機検証用。本番ホストのみで動く) | `node scripts/build-mobile.mjs licensecheck` | iPhone 実機でのライセンス認証の前提確認(保存・暗号鍵・通信)。手動で使う(自動テストでは使わない) |
| `StockAssist-Mobile.devlic.obf.user.js`(任意) | `node scripts/build-mobile.mjs release --devlic --obfuscate`、`LICENSE_APP_FILE` で指定 | 難読化版での `license.spec.ts` |

Playwright は Chromium を使います。環境によっては標準の場所から起動できないため、`STOCK_ASSIST_CHROMIUM` で実行ファイルを指定できます(未指定時は `%USERPROFILE%\pw-chromium\chrome.exe`、無ければ Playwright 標準)。モバイル E2E は **iPhone 相当の画面サイズ・タッチ設定にした Chromium** であり、WebKit/Safari ではありません。

### ローカルの workerd スモーク(Cloudflare アカウント不要)

```powershell
npx wrangler d1 migrations apply DB --local --config license-server/wrangler.toml
npx wrangler dev --local --port 8799 --config license-server/wrangler.toml   # 別ターミナル
node scripts/smoke-worker.mjs
```

`license-server/.dev.vars`(`SIGNING_KEY_JWK`、`PEPPER`)が必要です。スクリプトはローカル D1 に直接テスト用ライセンスを入れるため、**デプロイ済みの本番には使えません**。

## 4. フォルダ構成

| パス | 内容 |
|---|---|
| `src/types` | 共通の型(`PageSnapshot`、`FlowState`、`Capabilities`、`FlowAction` など)とメッセージ型 |
| `src/core` | 純粋ロジック。`flow.ts`(`decide()`)、`status.ts`、`scheduler.ts`、`validation.ts`、`log.ts`、`errors.ts`、`dedupe.ts`、`metrics.ts` |
| `src/adapters` | サイト別アダプター(`mellojoy.ts`、`mock.ts`)と登録(`index.ts`) |
| `src/content` | `controller.ts`(ページ上の実行役。Chrome と Userscript で共用)、`boot.ts`(Chrome 用) |
| `src/background` | `service.ts`(状態遷移・通知・アラーム。**モバイルも共用**)、`index.ts`(Chrome の Service Worker) |
| `src/storage` | `store.ts`(型付きストア、`StorageArea` 抽象) |
| `src/sidepanel`、`src/notifications`、`offscreen.html`、`sidepanel.html`、`manifest.template.json` | PC 拡張の UI・通知・マニフェスト |
| `src/mobile` | `userscript/`(販売用エントリ)、`ui/`(パネル UI)、`runtime/`(Env 差し替えと移行)、`storage/`(Kv、キャッシュ)、`notifications/`(音・振動・Wake Lock)、`demo/`(アプリ内模擬ストア)、`poc/`、`licensecheck/`(実機検証用) |
| `src/license` | `client/`、`server/`、`shared/`(認証クライアント・サーバー・共通プロトコル) |
| `mock-store` | PC 拡張に同梱する模擬 EC サイト |
| `license-server` | `wrangler.toml`、D1 マイグレーション(`migrations/`)、製品の初期データ(`seed/0001_products.sql`) |
| `scripts` | `build.mjs`、`build-mobile.mjs`、`license-keys.mjs`、`package-mobile.mjs`、`make-pdf.mjs`、`security-scan.mjs`、`smoke-worker.mjs`、`icons.mjs` |
| `tests` | `unit`、`license`、`mobile`、`e2e`(PC)、`bench` |
| `docs`、`release`、`release-src` | 調査・チェックリスト、計測結果と PoC の ZIP、購入者向け同梱物の原稿(作成中) |
| `license-secrets` | 開発用の署名鍵・ペッパー(`.gitignore` 済み。**販売用の鍵とは別に生成すること**) |

## 5. 検証状況

テストの件数と最新の結果は [TEST_REPORT.md](TEST_REPORT.md) を参照してください(本書には件数を書きません。本書の作成者は再実行していません)。

| 項目 | 状況 |
|---|---|
| Vitest(単体 + ライセンス) | `tests/unit` と `tests/license`(サーバー・クライアント・Cloudflare Access の JWT 検証 `access.test.ts` を含む)。件数は TEST_REPORT.md |
| Playwright モバイル | ライセンス E2E を含む。Chromium による模擬 |
| PC 拡張 E2E | フル実行で **間欠的に失敗することがある**(「順番待ち」)。単独では合格。**原因は未特定**(作成時の報告) |
| ローカル workerd スモーク | `scripts/smoke-worker.mjs`(結果は TEST_REPORT.md) |
| 性能計測 | 模擬環境のみ。[release/BENCHMARK_REPORT.md](release/BENCHMARK_REPORT.md) |
| iPhone 実機 | **PoC パネルの表示のみ確認**。音・Wake Lock・通知・バックグラウンド挙動・GM ストレージ・Userscripts からの通信・IndexedDB の鍵保管・iCloud 二重化などはすべて【未確認】。ライセンス認証の前提(保存・暗号鍵・通信)を実機で確かめる検証用スクリプト `StockAssist-LicenseCheck.user.js`(`src/mobile/licensecheck/`)は用意してあるが、**実機での実行結果はまだ無い** |
| 実店舗 | セレクタ未検証。実店舗での購入実績・速度の実測はなし |
| 法務 | 利用許諾・プライバシーポリシーは専門家の確認が必要(未実施) |

ライセンス機構は完全なコピー防止ではありません。難読化・署名トークン・1ライセンス1インストールは、複製を難しくする抑止策です(テストにも、鍵を複製すると同一環境として認証できてしまう限界が記録されています)。

## 6. ドキュメント

- [REQUIREMENTS.md](REQUIREMENTS.md): 要件と実装状況
- [ARCHITECTURE.md](ARCHITECTURE.md): 設計(レイヤー、`decide()`、ストレージ、ビルド、アダプター追加手順)
- [MAINTENANCE_GUIDE.md](MAINTENANCE_GUIDE.md): 店舗変更への対応、更新配布、鍵の扱い、既知の制限
- [RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md): リリース前の確認項目
- [docs/RESEARCH.md](docs/RESEARCH.md): 技術調査・規約調査
- [docs/POC_DEVICE_CHECKLIST.md](docs/POC_DEVICE_CHECKLIST.md): iPhone 実機確認の手順
- [PLAN.md](PLAN.md): 開発計画(一部が古い。下記参照)
- ライセンス関連(別担当が作成。本書では内容を重複させません):
  [docs/LICENSE_REQUIREMENTS.md](docs/LICENSE_REQUIREMENTS.md)、[docs/LICENSE_ARCHITECTURE.md](docs/LICENSE_ARCHITECTURE.md)、
  [docs/API_SPECIFICATION.md](docs/API_SPECIFICATION.md)、[docs/DATABASE_SCHEMA.md](docs/DATABASE_SCHEMA.md)、
  [docs/DEPLOYMENT_GUIDE.md](docs/DEPLOYMENT_GUIDE.md)、[docs/ADMIN_GUIDE.md](docs/ADMIN_GUIDE.md)、
  [docs/CUSTOMER_ACTIVATION_GUIDE.md](docs/CUSTOMER_ACTIVATION_GUIDE.md)、[docs/DEVICE_CHANGE_GUIDE.md](docs/DEVICE_CHANGE_GUIDE.md)、
  [docs/INCIDENT_RESPONSE_GUIDE.md](docs/INCIDENT_RESPONSE_GUIDE.md)、[docs/INFRA_COST_REPORT.md](docs/INFRA_COST_REPORT.md)

## 7. 既知の不整合(作成時に確認したもの)

- (解消済み)以前あった「存在しない `scripts/package.mjs` を呼ぶ `npm run package`」は `package.json` から削除され、`npm run package:mobile` に置き換わった。
- (解消済み)`npm run build:mobile` は `poc --dev` と `licensecheck --dev` も作るようになった。ただし販売用 `release` は含まれず、環境変数付きの `npm run build:release` が別に必要(販売用はテストの「対象外ドメイン」でも使う)。
- `PLAN.md` が古い(単体テスト 103 件の記載、STEP 2 以降が未着手のまま、ディレクトリ構成が「予定」のまま)。
- `package.json` の `description` は Chrome 拡張のみを述べている。
- 作成時点の `dist-mobile/StockAssist-Mobile.user.js` は、確認用の仮の接続先(`@connect license.review.invalid`)で作った成果物で、**販売できない**。リリース前に、本番の `LICENSE_API_URL` と公開鍵で必ず作り直すこと。なお `package-mobile.mjs` の「仮の接続先」検査は `example.com` / `example.invalid` / `REPLACE_WITH` を探す実装で、この `license.review.invalid` を拒否するかは未確認。`@connect` の値は目で確認すること。
