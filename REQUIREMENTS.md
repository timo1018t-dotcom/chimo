# 要件定義書(統合版)

> **v1.1.0(2026-12-03〜)の変更:** 本番のお店の自動購入(カート投入〜チェックアウト画面まで)を、**利用者が設定でオンにしたときだけ動く機能**として追加しました(既定はオフ)。下の S-03 や M-06 の「実店舗では無効」は、設定がオフのときの仕様です。最新の設計・仕様は [docs/DESIGN_SPEC.md](docs/DESIGN_SPEC.md) を参照してください。

最終更新: 2026-12-02 / 状態の凡例: **実装済み**(コードとテストあり)/ **一部**(一部のみ、または検証が限定的)/ **未実装**

## 0. 本書の位置づけと注意

- モバイル版の原仕様(FR-01〜FR-11)の**原文はリポジトリ内に存在しません**(検索で見つかった番号は `src/mobile/ui/app.ts` のコメント「FR-08」のみ)。
  そのため、本書は実装から要件を整理し、**整理用の ID(M-xx)**を付けました。原仕様の番号が分かっているのは FR-08(背景・画面非表示の扱い)と FR-11(更新フロー)だけで、他は【未確認】です。原文をお持ちの方は、対応表を完成させてください。
- 「実装済み」は **自動テスト(模擬環境)で確認できた**という意味です。iPhone 実機での動作確認が取れているのは **PoC パネルの表示のみ**で、音・Wake Lock・通知・バックグラウンド・GM ストレージ・通信などはすべて【未確認】です。
- 実店舗の自動化は規約上無効です(2章)。模擬ストアでの検証結果を、実店舗での動作や購入成功の根拠にしてはいけません。

## 1. 製品の前提

| 項目 | 内容 |
|---|---|
| 性格 | 限定商品の購入支援(非公式)。最初の対象は MellojoyJapan(Shopify) |
| モバイル | 単一の `.user.js`(iPhone Safari + Userscripts)。バックエンド不要(ライセンス認証を除く) |
| PC | Chrome 拡張(MV3)。実装済み・凍結・保守対象 |
| 共有 | `src/core`、`src/adapters`、`Service`/`Store`/`Controller` |
| 規約 | 実店舗では自動監視・自動カート・自動チェックアウトを無効化(`OPERATOR_PERMISSION`)。通知・カウントダウン・表示補助のみ |

## 2. 機能要件(モバイル版)

| ID(原仕様) | 要件 | 状態 | 実装 | テスト | 備考 |
|---|---|---|---|---|---|
| M-01 | 販売開始時刻(JST)の設定、次回時刻の算出、カウントダウン表示 | 一部 | `src/core/scheduler.ts`、`src/mobile/ui/app.ts` | `tests/unit/scheduler.test.ts`、`tests/mobile/app.spec.ts` | モバイル UI に**曜日の編集欄がない**(毎日が既定)。曜日指定は PC のサイドパネルのみ |
| M-02 | 販売開始の N 分前の事前通知と、開始時刻の通知 | 実装済み | `Service.onAlarm`、`runtime.tick()`(250ms ごと) | `tests/unit/service.test.ts`、`app.spec.ts` | 実機での定時通知は【未確認】。ページが生きている間だけ動く |
| M-03 | 通知手段: 画面内バナー(主)、音・振動・端末通知(補助) | 一部 | `src/mobile/notifications/feedback.ts`、`runtime.ts` | `app.spec.ts`(通知音テスト)、`poc.spec.ts` | 画面内通知のみ自動テストで確認。音・振動・Notification の実機動作は【未確認】 |
| M-04 | 商品URL・数量・価格上限の登録と入力検証 | 実装済み | `src/core/validation.ts`、`app.ts` 設定画面 | `tests/unit/core.test.ts`、`app.spec.ts` | https のみ許可 |
| M-05 | 在庫表示の読み取りと通知(実店舗は表示補助のみ) | 一部 | `src/adapters/mellojoy.ts`(`parse`)、`Controller` | `tests/unit/controller.test.ts`(開発者が作った Shopify 風 DOM) | **セレクタは実サイトで未検証**。読めなければ `needs_check`(誤って在庫ありとしない) |
| M-06 | 自動監視・カート・チェックアウト(模擬ストアのみ) | 実装済み | `src/core/flow.ts`、`Controller`、`src/adapters/mock.ts` | `flow.test.ts`、`controller.test.ts`、`app.spec.ts` のシナリオ | 実店舗では `capabilities` が全て false のため動かない(仕様) |
| M-07 | 安全停止(ログイン・CAPTCHA・サーバーエラー・想定外画面・価格超過・数量超過・別商品混入・タイムアウト)と決済のユーザー引き渡し | 実装済み | `decide()`、`ERROR_GUIDE` | `flow.test.ts`、`app.spec.ts`(9シナリオ) | 決済ボタンは押さない。チェックアウトで入力しない |
| M-08(FR-08) | 画面非表示・通信断などの扱い | **一部(警告のみ・実機未確認)** | `app.ts` の `onVisibility`/`onOffline`、`Feedback.acquireWakeLock`、`Service.restore` | `app.spec.ts`(見えなかった時間・通信切断の警告、休止中に開始時刻を過ぎた場合) | バックグラウンドでの動作継続は**実現していない**。復帰時に警告とログを出すだけ。Wake Lock の対応可否も【未確認】 |
| M-09 | アプリ内デモ(模擬ストア、9シナリオ) | 実装済み | `src/mobile/demo/` | `app.spec.ts`(UI操作と各シナリオ) | iframe + 仮想ホスト `demo.stock-assist.invalid` |
| M-10 | ログ(保存1000件・画面表示100件、個人情報の除去) | 一部 | `src/core/log.ts`、`app.ts` ログ画面 | `core.test.ts`、`app.spec.ts` | **モバイルにはログのエクスポート(CSV/JSON)画面がない**(PC のみ) |
| M-11 | 設定の保存・復元・移行 | 実装済み | `src/mobile/storage/kv.ts`、`kvArea.ts`、`runtime/migrate.ts` | `app.spec.ts`(復元、localStorage フォールバック、PoC 設定の引き継ぎ) | 実機の GM ストレージの挙動は【未確認】 |
| M-12(FR-11) | 更新フロー | **一部** | 使い方画面の「更新手順」、`CHANGELOG`(`app.ts`) | `app.spec.ts`(使い方画面) | **note で配布する新しい .user.js にファイルを差し替える方式**。自動更新サーバー・`@updateURL` はなし。差し替え後の Userscripts の反映挙動は【未確認】 |
| M-13 | チュートリアル・使い方・端末診断表示 | 実装済み | `app.ts` | `app.spec.ts` | 診断は実機確認のために用意したもの |
| M-14 | 設定のエクスポート/インポート | **未実装(モバイル)** | `Service` に処理はあるが、モバイル UI がない | PC は `service.test.ts` | PC のサイドパネルにはある |
| M-15 | Android 対応 | **未実装・未検証** | — | — | Userscripts は iOS/macOS 専用。Firefox + Violentmonkey/Tampermonkey は【未確認】 |

## 3. 安全要件

| ID | 要件 | 状態 | 根拠 |
|---|---|---|---|
| S-01 | 決済の確定は常にユーザー。ツールは決済・入力を行わない | 実装済み | `decide()` の `checkout`/`payment`、`Controller` の `handoff`。テスト: `flow.test.ts` |
| S-02 | CAPTCHA・順番待ち・数量制限・アクセス制限を回避しない | 実装済み | 順番待ちは `wait`、他は `stop`。テスト: `app.spec.ts`(captcha/queue/limit) |
| S-03 | 実店舗の自動化は無効 | 実装済み | `OPERATOR_PERMISSION`。テスト: `flow.test.ts`(capabilities)、`controller.test.ts`(real-shop adapter) |
| S-04 | 不明な状態では停止または確認要求 | 実装済み | `needs_check`、`unexpected_page`。構造変更シナリオ |
| S-05 | カート追加の二重実行を防ぐ | 実装済み | `cartAttempted` を**クリック前に**保存。`Service.patchFlow` は戻さない |
| S-06 | ログに個人情報・認証情報を残さない | 実装済み | `sanitize()`(クエリ、メール、12桁以上の数字、長いトークン)。CSV は式注入対策 |
| S-07 | 対象外ドメインでは動作しない | 実装済み | `@match` と `__ALLOWED_HOSTS__`。テスト: 「対象外ドメイン」 |
| S-08 | 販売ファイルにテスト用の口(`__stockAssist`、`__SA_LICENSE__`)を含めない | 一部 | `__DEV__` で分岐。`scripts/security-scan.mjs`(`npm run security:scan`)と `package-mobile.mjs` が `__stockAssist` や localhost、秘密鍵らしき値の混入を検査する。ただし作成時点の `dist-mobile` の販売用成果物は仮の接続先で作った確認用ビルドで、**本番値で作った最終ビルドでの再確認が必要** |
| S-09 | 外部通信の制限 | 実装済み | 通常動作は通信しない(テストで確認)。販売ビルドは認証サーバーのみ(`@connect`) |

## 4. 性能要件

数値は [release/BENCHMARK_REPORT.md](release/BENCHMARK_REPORT.md)(**模擬ストア・開発 PC・headless Chromium**)。実機・実店舗の性能は**未測定**です。

| ID | 目標 | 模擬環境の結果 | 状態 |
|---|---|---|---|
| P-01 | 在庫検知からチェックアウト到達まで 2 秒以内 | 100/100 成功。平均 約118ms・P95 153ms・最大 262ms(最新の計測。以前の計測は平均 約24ms・最大 42ms。同じPCでも負荷で数倍変わる) | 模擬環境で達成。実機【未測定】 |
| P-02 | パネル表示 1 秒以内 | 平均 95.7ms(10 回)。テストの閾値は 1400ms | 模擬環境で達成。実機【未測定】 |
| P-03 | タブ切り替え 200ms 以内 | 最大 62ms(20 回) | 模擬環境で達成 |
| P-04 | 設定保存 300ms 以内 | 最大 48ms(20 回) | 模擬環境で達成。保存先はメモリ代替で、実機の GM ストレージは【未測定】 |
| P-05 | 初回セットアップ 5 分以内 | 未評価 | 実機での導入実測が必要 |
| P-06 | 認証通信を購入フローの最中に行わない | `shouldDeferLicense()`(開始5分前から・フロー中は延期) | 実装済み。`license.spec.ts` で確認 |

## 5. コスト・運用要件

| ID | 要件 | 状態 |
|---|---|---|
| C-01 | モバイル版は自前サーバーなし・PC 不要で動く(ライセンス認証を除く) | 実装済み。ランタイム依存パッケージはなし(`package.json` は devDependencies のみ) |
| C-02 | ライセンスサーバーは無料枠で運用できる設計 | 設計意図あり(`service.ts` のコメント)。レート制限は先に読み取り、上限に達したらカウンターを書かない設計で、成功した更新(verify/refresh)はイベントを書かない。ただし分散した攻撃は防げない。無料枠の数値と見積もり、未認証の `challenge` による無料枠の使い切りリスクは [docs/INFRA_COST_REPORT.md](docs/INFRA_COST_REPORT.md) を参照(最新の公式値は【未確認】) |
| C-03 | 第三者ライセンスの一覧化 | 未実施(`docs/RESEARCH.md` の G に予定として記載) |

## 6. ライセンス要件(要約。詳細は docs を参照)

正式な要件は [docs/LICENSE_REQUIREMENTS.md](docs/LICENSE_REQUIREMENTS.md)(FR-L01〜)にあります。設計は [docs/LICENSE_ARCHITECTURE.md](docs/LICENSE_ARCHITECTURE.md)、運用は [docs/DEPLOYMENT_GUIDE.md](docs/DEPLOYMENT_GUIDE.md) と [docs/ADMIN_GUIDE.md](docs/ADMIN_GUIDE.md)。以下は本書の ID(L-xx)と実装の対応を示す要約で、FR-L との番号対応は取っていません。

| ID | 要件 | 実装・テスト |
|---|---|---|
| L-01 | 1 ライセンス = 1 インストール | `ux_installations_slot` などの部分ユニークインデックス(`0001_init.sql`)。`server.test.ts`、`license.spec.ts`(同時認証で片方のみ成功) |
| L-02 | キー平文を保存しない | `key_hash`(HMAC-SHA256 + ペッパー)と末尾4文字のみ |
| L-03 | 署名トークン(ES256、有効 24 時間)。6 時間たったら更新 | `token.ts`、`client.ts`。通信不能時は最大 24 時間の猶予 |
| L-04 | 機種変更は無料。自主解除は 30 日に 1 回 | `release`/`reset-request`。紛失時は申請(キーと理由と**連絡先(3 文字以上・必須)**)→管理者が解除、または却下 |
| L-05 | 管理画面・管理 API は Cloudflare Access で保護(未設定なら全拒否)。管理者の変更操作(POST)は同一オリジンのみ(CSRF 対策) | `access.ts`、`handler.ts`。`access.test.ts`(JWT 検証)、`server.test.ts`(CSRF)。smoke で未認証 401 を確認 |
| L-06 | コピー防止は抑止であり完全ではない | `client.test.ts` に限界(鍵の丸ごと複製)をテストとして記録 |
| L-07 | 管理者の発行・再発行・停止・解除・却下は、管理者のメールアドレスつきで履歴に残る | `service.ts`(`admin_issue`、`admin_reissue`、`admin_reset_reject` ほか)。`server.test.ts` |
| L-08 | 停止・無効にされた端末は、再開後に再認証なしで自動復帰できる(解除・署名不一致などは再認証が必要) | `client.ts`(停止中は 10 分おきに更新を試みる)。`client.test.ts` |
| L-09 | 認証サーバーへの大量リクエスト対策(チャレンジ発行・初回認証・機種変更の申請・登録解除をレート制限。verify/refresh 自体は制限しない)。制限は先に読み取り、上限に達したらカウンターを書かない(拒否の履歴は、同じ IP・同じ種類なら 10 分に 1 行だけ書く) | `service.ts` の `LIMITS`。`server.test.ts`。分散した攻撃は防げない |

## 7. PC 版(Chrome 拡張)の状況

| 項目 | 状態 |
|---|---|
| MV3、サイドパネル(アシスト/設定/ログ)、アラーム通知、ログの CSV/JSON、設定の入出力、拡張内の模擬 EC | 実装済み |
| 単体テスト | `tests/unit`(Service/Controller/flow など) |
| E2E | `tests/e2e/demo-flow.spec.ts` 13 件。**間欠失敗が 1 回あり、原因未特定** |
| 未実施 | 設定・ログ・スケジュール・再起動・Mellojoy 受動モードの E2E(`PLAN.md` の記載) |
| ライセンス認証 | **組み込まれていない**(コード上、`src/license` を使うのはモバイルのみ) |

## 8. 未実装・未検証の一覧

- 実機(iPhone)での全項目(PoC パネル表示を除く)
- 実店舗でのセレクタ動作、実店舗での性能
- Android の対応可否
- モバイルのログ・設定のエクスポート、曜日の編集
- バックグラウンドでの動作継続(警告のみ)
- 自動更新(ファイル差し替えのみ)
- PC 拡張 E2E の不安定の原因調査
- 第三者ライセンスの一覧、セキュリティレビュー、`npm audit`
