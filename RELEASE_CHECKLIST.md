# リリースチェックリスト

最終更新: 2026-12-02(リポジトリの状態に基づく)/ `[x]` = 済み、`[ ]` = 未了または未確認
テストの件数と最新の結果は [TEST_REPORT.md](TEST_REPORT.md) を参照(本書には件数を書きません。本書の作成者は再実行していません)。**所有者の承認なしに、公開・価格設定・販売開始をしないこと。**

## A. コード・テスト

- [x] Vitest(単体 + ライセンス。Cloudflare Access の JWT 検証、CSRF・監査履歴・却下・レート制限・CSV のサーバーテスト、停止→再開のクライアントテストを含む)。件数は TEST_REPORT.md
- [x] Playwright モバイル(ライセンス E2E を含む。Chromium による模擬)。件数は TEST_REPORT.md
- [x] ローカル workerd スモーク(結果は TEST_REPORT.md)
- [x] 性能計測レポートあり(`release/BENCHMARK_REPORT.md`。**模擬環境のみ**)
- [ ] リリース直前に `npm run typecheck` と全テストを再実行(本書作成時は未実施)
- [ ] PC 拡張 E2E の間欠失敗(フル実行で「順番待ち」が 1 回失敗)の原因調査。**原因未特定**
- [ ] PC 拡張 E2E の残り(設定・ログ・スケジュール・再起動・Mellojoy 受動モード)
- [ ] `MellojoyAdapter` のセレクタを実サイトで確認(所有者が自分のブラウザで確認)。**未検証**
- [ ] パッケージ手順の確定(`npm run package:mobile` と `npm run pdf` が用意された。実際に販売用の入力で ZIP を作って確認する)
- [ ] 検証に必要な全ビルドの作成(`npm run build:mobile` で検証用5種。販売用 `release` は環境変数付きの `npm run build:release` が別に必要。README 参照)

## B. セキュリティ

- [x] 販売ビルドは秘密鍵(`d` を含む JWK)を埋め込もうとすると失敗する(`build-mobile.mjs`)
- [x] ライセンスサーバーの管理画面・管理 API は未認証だと 401(smoke で確認。Access 未設定時は全拒否)
- [x] 販売ファイルにライセンスの秘密鍵・ペッパー・管理者キーを含めない設計(公開鍵のみ埋め込み)
- [ ] 最終の販売ビルドで `__stockAssist`、`__SA_LICENSE__`、localhost が含まれないことを確認(難読化前の成果物で。MAINTENANCE_GUIDE 7章)。`npm run security:scan`(`scripts/security-scan.mjs`)と `package-mobile.mjs` の検査も、本番の接続先・公開鍵で作った最終ビルドで実行する。作成時点の `dist-mobile/StockAssist-Mobile.user.js` は仮の接続先(`license.review.invalid`)で作った確認用ビルドで、販売できない
- [ ] 管理画面・管理 API が、同一オリジンの POST だけを受け付けること(CSRF 対策。自動テストあり)、管理者の操作が履歴にメールアドレスつきで残ること(発行・再発行・却下を含む)を、デプロイ後の本物の環境で確認
- [ ] `npm audit` の実施と結果の記録(未実施)
- [ ] セキュリティレビュー(`PLAN.md` で未着手)
- [ ] 販売用の署名鍵・ペッパーを新規に生成(`license-secrets/` は開発用)
- [ ] Git 管理の開始と、秘密情報(`license-secrets/`、`.dev.vars`、`.wrangler/`)がコミットされないことの確認。現在リポジトリは未初期化で、`.gitignore` のみ存在
- [ ] 難読化・ライセンス機構を「完全なコピー防止」と表現していないか、販売ページの文面を確認

## C. ドキュメント

- [x] README.md、REQUIREMENTS.md、ARCHITECTURE.md、MAINTENANCE_GUIDE.md、RELEASE_CHECKLIST.md
- [x] `docs/RESEARCH.md`、`docs/POC_DEVICE_CHECKLIST.md`
- [x] ライセンス関連の docs が存在する(`LICENSE_REQUIREMENTS`、`LICENSE_ARCHITECTURE`、`API_SPECIFICATION`、`DATABASE_SCHEMA`、`DEPLOYMENT_GUIDE`、`ADMIN_GUIDE`、`CUSTOMER_ACTIVATION_GUIDE`、`DEVICE_CHANGE_GUIDE`、`INCIDENT_RESPONSE_GUIDE`、`INFRA_COST_REPORT`。別担当が作成)
- [ ] 上記 docs の内容レビューと、本書・README との整合確認(本書の作成者は内容を精査していない)
- [ ] 購入者向け同梱物(`release-src`): `はじめに.txt`、`インストール手順.html`、`ライセンス認証マニュアル.html`、`操作マニュアル.html`、`FAQ.txt`、`利用許諾.txt`、`プライバシーポリシー.txt`、`更新履歴.txt` のファイルは存在する(`note_article.md`、`demo-video-script.md` は販売ページ・動画の原稿で、ZIP には入らない)。内容の最終確認(特に利用許諾・プライバシーポリシーの専門家レビュー)と PDF 化(`npm run pdf`)は未了
- [ ] `PLAN.md` を現状に更新(テスト件数、STEP 2 以降の完了状況、ディレクトリ構成)
- [ ] 第三者ライセンスの一覧化(`docs/RESEARCH.md` の G。未実施)
- [ ] `CHANGELOG`(`src/mobile/ui/app.ts`)と購入者向けの更新履歴を最新にする

## D. ライセンスサーバー(Cloudflare Workers + D1)

- [x] ローカルでの動作確認(workerd スモーク、Vitest のサーバーテスト)
- [x] `wrangler d1 create assist-license` を実行し、`wrangler.toml` の `database_id` を置き換えた(2026-12-03)
- [x] 本番 D1 にマイグレーションを適用(0001_init。2026-12-03)
- [x] `SIGNING_KEY_JWK` と `PEPPER` を、本番用に新規生成した値で Worker の secret に登録(2026-12-03。テスト用の鍵は不使用)
- [ ] `license-secrets/prod/` のバックアップ(オフライン+パスワードマネージャーの2か所。**所有者の作業**。Cloudflare からは読み出せない)
- [x] Cloudflare Access を設定し、`ACCESS_TEAM_DOMAIN` と `ACCESS_AUD` を設定・再デプロイ(2026-12-03)。Zero Trust Free でも支払い方法と請求先住所の登録が要った(所有者が登録)。管理画面・管理APIはログインなしで 302、購入者向けAPIは 200/204(本番で確認。`docs/DEPLOYMENT_RESULT.md`)
- [x] 許可したメールで管理画面にログインして開けること(所有者が確認、2026-12-03。ワンタイムPIN)
- [x] 管理画面の「発行」(本番で確認、2026-12-03。購入参照 TEST-001 で発行し、履歴に `admin_issue` が管理者のメールつきで残った)
- [ ] **テスト用ライセンス(購入参照 TEST-001、末尾 FVT0)の後始末**: iPhone での認証テストの後に、管理画面で「無効にする」(または「返金済みにする」)にし、履歴を確認する。販売前に、テスト用の行が有効なまま残っていないこと
- [x] 製品レコード(`products`)の作成: `stock-assist-mobile`(有効)と `ticket-assist-mobile`(無効・将来用)を投入(2026-12-03)
- [x] デプロイ(`https://assist-license.assist-tools-jp.workers.dev`。2026-12-03)
- [ ] **管理画面の保護と、購入者 API の到達性を両方確認**。Cloudflare Access が `workers.dev` のホスト名を保護できるかは【未確認】。オーナーが、(a) `/admin` と `/api/v1/admin/*` はログインなしでは開けない(401 等)、(b) `/api/v1/license/*`(購入者の認証)はログインなしで届く、の両方を実際に確かめる(`docs/DEPLOYMENT_GUIDE.md`)
- [ ] **デプロイ後のスモーク確認**。`scripts/smoke-worker.mjs` はローカル D1 に直接書き込むため本番には使えない。本番向けは `npm run verify:deployment -- https://<URL>`(公開APIだけを叩く9項目。**本番で 9/9 合格(2026-12-03)**。管理画面が 401 なのは、Access 未設定で全拒否のため。Access の保護そのものは未確認)。PC からの通し確認は `npm run test:prod`(**本番で合格**)
- [x] 本番 DB にテスト用ライセンスが残っていないことを確認(`licenses` / `installations` / `activation_events` / `rate_limits` = 0件。2026-12-03)
- [ ] 無料枠の範囲に収まるかの確認(`docs/INFRA_COST_REPORT.md`。最新の公式値は【未確認】。レート制限は上限到達後に書き込まないが、分散した攻撃は防げず、未認証の `challenge` で無料枠を使い切られ得る点も同書に記載あり)

- [x] 認証ログの自動削除(180日)を実装し、本番へ反映(2026-12-03)。本番での最初の自動実行は未確認(`docs/DEPLOYMENT_RESULT.md` の 2c)

## E. 実機(iPhone)での確認

実機で確認できているのは **PoC パネルの表示のみ**(ユーザー報告)です。以下はすべて未了です(手順は `docs/POC_DEVICE_CHECKLIST.md` と `licensecheck` スクリプト)。ライセンス認証の前提(GM ストレージ・非抽出鍵・IndexedDB・認証サーバーへの通信)を iPhone 実機で確かめる検証用スクリプトは `StockAssist-LicenseCheck.user.js`(`node scripts/build-mobile.mjs licensecheck` で作る本番ホスト限定のビルド。`src/mobile/licensecheck/index.ts`)で、実機での実行結果はまだありません。

- [x] PoC パネルが iPhone の Safari + Userscripts で表示された(ユーザー報告。iOS バージョン・機種は記録なし)
- [ ] 導入手順(ZIP 展開 → Userscripts フォルダへ配置 → Safari で有効化)が 5 分以内でできる。所要時間と迷った箇所の記録
- [ ] 販売ビルド(`StockAssist-Mobile.user.js`)が実店舗ドメインで表示される(CSP の影響を含む)
- [x] 保存方式の診断: `GM.*` で書け、実行を重ねても「前回=3」が残った(2026-12-03、`docs/REAL_DEVICE_RESULTS.md`)。「Safari を完全に閉じた後」「iPhone 再起動後」を分けた確認は未了
- [ ] 通知音: 開始のタップで鳴る/消音スイッチ・音量の影響/鳴らない場合の画面表示
- [ ] 振動、端末通知(許可画面の挙動)、Wake Lock(対応可否と再取得)
- [ ] カウントダウンの精度(タブ切り替え・他アプリ・画面ロック後の復帰時の時刻と警告)
- [ ] 休止中に開始時刻を過ぎた場合の警告と、勝手に再開しないこと
- [x] Userscripts からの認証通信(`GM.xmlHttpRequest`、`@connect`、CORS): **本番の認証サーバーへ HTTP 200(nonce が返った)。fetch でも HTTP 200(2026-12-03、実機)**
- [x] IndexedDB への非抽出鍵の保存と、再読み込み後の署名(`indexeddb-nonextractable`。2026-12-03 に実機で確認)
- [ ] (一部確認済み)ライセンス認証の一連: **初回認証は実機・本番で成功し、管理画面にも反映された(2026-12-03)**。未確認: Safari を閉じた後の保持、機種変更の解除、通信できない場合の猶予、停止→再開後の自動復帰
- [ ] 更新: 新しいファイルへ差し替え後に反映され、設定が引き継がれる。iCloud 同期の遅延・二重化の有無
- [ ] デモ(9 シナリオ)が Safari で最後まで動く
- [ ] 実店舗の商品ページで、在庫表示・価格の読み取り結果を確認(通知のみ。自動操作なし)
- [ ] 対応する最低 iOS(15.1 は表記。実機検証した版のみ「確認済み」と書く)、小さい画面の機種での表示
- [ ] 実機での性能(パネル表示、操作の反応、保存速度)の測定
- [ ] Android: 未検証のまま。対応を謳わない(販売ページに「Android 非対応」と書くか、検証後に追記)

## F. 販売ビルドの環境変数

| 変数 | 内容 | 決定済み |
|---|---|---|
| `LICENSE_API_URL` | 認証サーバーの URL(https のみ、パスなし) | [ ] |
| `LICENSE_PUBLIC_JWK_FILE` | `signing-public.jwk.json`(販売用に新規生成したもの) | [ ] |
| `SUPPORT_CONTACT` | 認証画面に表示する問い合わせ先の案内文 | [ ] |
| `PRODUCT_ID` | 既定 `stock-assist-mobile`(サーバーの製品 ID と一致) | [ ] |
| `DIST_ID` | 任意。再配布追跡の目印(個人情報は入れない) | [ ] |

- [ ] `npm run build:release` が成功し、ヘッダーの `@match` が本番ホストのみ、`@connect` が認証サーバーのホストになっている
- [ ] 難読化版で `license.spec.ts` が通る(`LICENSE_APP_FILE` に `.obf` を指定)

## G. パッケージ作成

- [ ] 配布 ZIP の中身を確定(`StockAssist-Mobile.user.js` + `release-src` の購入者向け文書。`npm run package:mobile` が作る9ファイル。PDF は先に `npm run pdf`)。`.dev`/`.devlic`/PoC/`licensecheck` を**含めない**
- [ ] ファイル名を `StockAssist-Mobile.user.js` から変えない(更新時の保存データ引き継ぎのため)
- [ ] ZIP を展開して中身を確認(余計なファイル・秘密情報がない)。ハッシュ値を記録
- [ ] `release/StockAssist-Mobile-PoC.zip` は PoC 用。販売物として出さない

## H. note への出品

- [x] note のヘルプを確認(2026-12-02、アプリ内ブラウザ。`docs/RESEARCH.md` の C): ZIP 添付可、1ファイル50MB、手数料(カード5%+プラットフォーム10%等)、返金は24時間以内、見出し画像1280×670px
- [ ] 所有者が確認: ソフトウェア・ツール販売が禁止事項に当たらないか(明記なし)、特商法の表示の設定、加盟店規約、返金設定
- [ ] 公開後に、自分のアカウントでZIPをダウンロードでき、ウイルスチェックで弾かれないこと(難読化スクリプトの誤検知は未確認。公開前には試せない)
- [x] 見出し画像(`release-src/images/note-header.png`、暫定・PC画面の撮影)、貼り付け用の記事(`release-src/note_article_paste.txt`)、暫定デモ動画(`release-src/demo/*.webm`、PC録画。再生内容は未目視)を用意。実機検証後に差し替え・撮り直し
- [ ] 記事の【要記入】(販売条件。`docs/SALES_CONDITIONS.md` と `npm run placeholders`)を埋め、`npm run note:paste` で貼り付け用を作り直す
- [ ] 商品説明の確認: 非公式であること、購入成功を保証しないこと、対応環境(iPhone / Safari / Userscripts)、実店舗では通知・カウントダウン・表示補助のみ、決済は自分で行うこと
- [ ] ライセンス発行の運用(購入確認 → 管理画面で発行 → キーの連絡 → 返金時は `refund`)
- [ ] 価格・公開日・公開の可否は**所有者が決定**(未決定)

## I. 法務・規約

- [ ] 利用許諾とプライバシーポリシー(ドラフト)を、専門家(弁護士等)に確認してもらう。認証サーバーが保持する情報(キーのハッシュ、IP のハッシュ、購入参照、任意の連絡先)を反映する
- [ ] 特定商取引法に基づく表記: note の規約上、表示の義務はクリエイター側にある(`docs/RESEARCH.md` の C)。具体的な記載内容は専門家またはnoteの案内で確認(【未確認】)
- [ ] **Mellojoy 運営者へ書面許諾を問い合わせる(自動化を有効にする前に)**。許諾が得られるまで `OPERATOR_PERMISSION` はすべて `false` のまま。許諾後も、許諾された範囲の機能だけを有効にする
- [ ] 規約の再確認(最終確認 2026-12-02。Section 19 により定期確認は利用者の責任)
- [ ] ページ上の表示を自動で読み取る機能(受動モード)自体が規約上許容されるかを専門家に確認
- [ ] 店舗名(MellojoyJapan)を商品説明・画面で使う際の表記(非公式であること)を確認
