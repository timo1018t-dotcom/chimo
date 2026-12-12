# promo-bot — 販促投稿BOT(設計書)

Stock Assist Mobile(将来は Ticket Assist Mobile など)の販促投稿を、Threads と X に出すための BOT。Cloudflare Workers の Cron Trigger + D1(無料枠のみ)で動く。認証サーバー(`../license-server/`)とは**別の Worker・別の D1**。

**状態(2026-12-03): 実装・テスト・ローカルのドライランまで完了。本番の Worker(`https://promo-bot.assist-tools-jp.workers.dev`)と D1 は、ドライランのままデプロイ済み。Threads のトークン未登録・投稿バンク未承認のため、実投稿はまだ始まっていない。** 手順は `docs/OWNER_SETUP.md`、規約・費用の調査は `docs/RESEARCH_PLATFORMS.md`。

## 1. 何をするか
- 所有者が**一度だけ承認した文面**(投稿バンク)の中から、重複しないように選んで投稿する。**Threads は、日本時間の8〜21時台に約2時間おき(1日7回)**(所有者の決定 2026-12-03)。X は手動用の文面を1日1回記録するだけ。時刻は日ごとにずれる。
- 投稿の直前に、リンター(禁止表現の検査)をもう一度かける。
- 既定は**ドライラン**(記録だけ)。実投稿は、所有者の明示の許可のあとだけ。

```
Cron(15分ごと) ─▶ runTick ─▶ [製品 × プラットフォーム]
   │  停止スイッチ(FORCE_HALT / halt:* / halt:<platform>)  ──▶ 止まっていれば何もしない
   │  今日の投稿枠(planner: 日付から決まる時刻)が来ているか ─▶ まだなら何もしない / 3時間以上過ぎたら「見送り」
   │  1日の上限(12)・最短間隔(Threads 1.5時間 / X 4時間)
   │  文面の選択(クールダウン Threads 2日 / X 14日・切り口の分散・ゆらぎ) → 承認(ハッシュ一致) → リンター(雛形・置き換え後)
   ├─ ドライラン: post_log に planned を記録(外部には何も送らない)
   └─ 実投稿   : 枠を「posting」で先に確保 → Threads/X に投稿 → posted + 投稿ID
                  失敗したら failed を記録し、そのプラットフォームを自動で停止(再試行しない)
```

## 2. 設計の方針と、その理由
| # | 方針 | 実際の設計 | 理由 |
|---|---|---|---|
| 1 | 「完全自動」を**承認済みバンクからの自動選択**で実現 | 文面は `products/<id>.json` の `bank`。承認は `approvedHash`(ID・対象・文面のハッシュ)。1文字変えると無効。承認は `npm run approve`(所有者が1本ずつ y) | AI が毎回自由に書くと、事実でない機能・誇張が混ざる危険がある。承認済みの文面だけが出る、をコードで強制できる |
| 2 | 投稿前リンター | `src/lint.ts`。成功の保証・あおり・誇張・売上の誇示・公式/提携風・本番での自動操作・**実機で未確認の内容**・スパム的な表現・リンク(許可ドメイン・短縮URL禁止)・文字数(Xは重み付き280/Threadsは500)。「〜しません」のような打ち消しは許す。**2026-12-12 の所有者の仕様変更で、「非公式」「購入の成功は保証しません」「運営元とは関係ありません」の必須チェック、店名(メロジョイ)の使用制限、「本番では自動操作をしない」ルール(auto_ops)は廃止。** 免責の文言が無いことだけを理由には、投稿を止めない(注意事項は、販売ページ・利用規約に書く)。残すもの: 購入成功の保証・架空の実績・公式/提携/お店が推奨しているように見せる表現・未確認の機能の断定・決済の代行 | note の禁止事項と、販売ページの制約に、投稿が反しないようにする。正規表現なので言い換えは見抜けない → **人の承認が本命**で、リンターは網 |
| 3 | 回数・間隔の上限、停止スイッチ、ログ、失敗時は停止、ドライラン | 1日の絶対上限12(設定で超えられない。当初は2。所有者の決定で引き上げ)/最短間隔(Threads 1.5時間・X 4時間)/同一文面の再投稿まで(Threads 2日・X 14日)/停止は3段(`FORCE_HALT`・`halt:*`・`halt:<platform>`)/`post_log`・`event_log`/失敗で自動停止・再試行なし/`DRY_RUN` 既定 true | |
| 4 | 最初はドライラン。最初の実投稿は所有者の明示のあと | **二重の鍵**: 実投稿は `DRY_RUN="false"`(デプロイ)**かつ** D1 の `live_ack`(`POST /live` に確認の合言葉)の両方がそろったときだけ。実投稿では、プレビュー用の「未承認も選ぶ」設定は無視される | 設定ミス・デプロイ1回だけでは実投稿にならない |
| 5 | 規約の確認 | `docs/RESEARCH_PLATFORMS.md` | |

### 方針から変えた点(理由つき)
1. **X は自動投稿せず、手動投稿用の文面を記録**(所有者が「X は手動のまま」と決定、2026-12-03)(`DRYRUN_PLATFORMS="x"`)。X API には無料枠が見つからず従量課金(投稿$0.015、URL付き$0.20)で、所有者の「有料契約はしない」と両立しないため。X の自動投稿の実装(OAuth 1.0a)は入れてあり、有効にするには3つの操作(クレジット購入・キー登録・`DRYRUN_PLATFORMS` から x を外す)が要る。
2. **Threads のトークンは D1 に保管**し、Cron で10日ごとに更新。Worker は自分の secret を書き換えられず、約60日で期限が切れるため。`THREADS_TOKEN`(secret)は初期値で、値を入れ替えたときだけ D1 に取り込む。D1 にトークンを置くリスク(D1 を読める人=アカウントの管理者)は、認証サーバーの署名鍵と同程度と判断。
3. **先頭の「【PR】」は外した**(2026-12-12、所有者の決定。`adLabel: null`。付けたい商品は、設定で付けられる)。販売者のアカウントからの宣伝であることが、読む人に分かるようにする(プロフィールの表示。所有者に確認中)。法的な確認は未了(調査メモ第4章)。
4. **文面の検査は「選んだ1〜数本だけ」**。無料枠の CPU 上限(1起動 10ms)に収めるため。
5. 管理用の HTTP は、`ADMIN_KEY` の合言葉が必須(未登録は503)。公開URLを持たせたくなければ `workers_dev = false`(Cron は動く)。

## 3. ファイル
```
promo-bot/
  wrangler.toml            Worker・Cron(15分ごと)・D1・vars(DRY_RUN / PLATFORMS / DRYRUN_PLATFORMS)
  migrations/0001_init.sql settings / post_log(枠ごとに一意) / event_log
  products/stock-assist-mobile.json   製品設定(名前・リンク・価格・広告表示・上限・投稿バンク)
  src/index.ts             scheduled(Cron)と fetch(管理用HTTP)
  src/engine.ts            実行の中心(安全策はここ。先頭のコメントに一覧)
  src/planner.ts           その日の投稿枠(日付・製品・プラットフォームから決まる擬似乱数)
  src/bank.ts              承認ハッシュ・文面の組み立て・選び方
  src/lint.ts              リンター
  src/adapters/threads.ts  Threads API(コンテナ→30秒待つ→公開 / トークン更新)
  src/adapters/x.ts        X API(OAuth 1.0a 署名・POST /2/tweets)
  src/threadsToken.ts      長期トークンの保管と更新
  src/admin.ts             /status /bank /halt /resume /live /live/off /run
  scripts/                 lint-bank(検査・レビュー用一覧)/ approve(承認)/ threads-exchange(長期トークンへの交換)/ bench-lint
  tests/                   Vitest(84件)
  docs/                    OWNER_SETUP.md / RESEARCH_PLATFORMS.md / BUFFER_X.md(X を Buffer 経由にする・任意) / BANK_REVIEW.md(承認待ちの全文面)
```

## 4. 設定
| 設定 | 場所 | 内容 |
|---|---|---|
| `DRY_RUN` | wrangler.toml vars | `"false"` のときだけ実投稿の候補(さらに `live_ack` が必要)。既定 `"true"` |
| `PLATFORMS` | vars | 有効なプラットフォーム。既定 `threads,x`(x は `DRYRUN_PLATFORMS` により記録だけ) |
| `DRYRUN_PLATFORMS` | vars | ここに入れたものは、実投稿モードでも常にドライラン。既定 `x` |
| `FORCE_HALT` | vars | `"true"` で全停止 |
| `PREVIEW_UNAPPROVED` | `.dev.vars`(ローカルだけ) | ドライランに限り、未承認の文面もプレビューとして選ぶ。**本番には入れない** |
| `ADMIN_KEY` / `THREADS_TOKEN` / `X_*` | wrangler secret | キー類 |
| 製品ごとの設定 | `products/<id>.json` | `link` / `price` / `adLabel` / `cooldownDays` / `platforms.<p>.{postsPerDay, windows, minIntervalHours}` / `bank` |

## 5. 複数の製品で使う(Ticket Assist Mobile など)
1. `products/ticket-assist-mobile.json` を作る(`stock-assist-mobile.json` をコピーして、名前・リンク・価格・`allowedLinkHosts`・投稿バンクを書き換える。文面は新しく書いて、承認する)。
2. `src/products.ts` に、import と配列への1行を足す。
3. `src/lint.ts` の「未確認の内容」(`unverified_*`)は、Stock Assist 用の事実に合わせている。製品ごとに事実が違うときは、その製品の確認済み/未確認に合わせてルールを見直す。
4. 1日の上限・最短間隔は、**アカウント(プラットフォーム)単位**で数える。製品が増えても、1アカウントの投稿は、コード上の絶対上限(12回/日)まで。

## 6. テスト
```powershell
npm test            # Vitest 84件(リンター46・投稿バンク・枠の計画・選び方・停止・二重の鍵・実投稿(偽のAPI)・トークン更新・管理HTTP・X署名)
npm run typecheck
npm run lint:bank   # バンク全文面のリンター結果
```
ローカルのドライラン(`wrangler dev --local`):
```powershell
npm run db:migrate:local
npm run dev         # .dev.vars に ADMIN_KEY と PREVIEW_UNAPPROVED=true が入っている(ローカル専用)
# 別のウィンドウで、時刻を進めて動かす(?at= はドライラン限定):
curl.exe -X POST -H "Authorization: Bearer local-test-key-not-a-secret" "http://127.0.0.1:8787/run?at=2026-12-04T13:00:00%2B09:00"
curl.exe -H "Authorization: Bearer local-test-key-not-a-secret" http://127.0.0.1:8787/status
```
(ポートは、起動時の表示に従う。)

## 7. 確認できたこと / できていないこと(2026-12-03)
**確認できたこと**
- `npm test` 84件が合格。`tsc --noEmit` が通る。安全策(実投稿の二重の鍵・未承認の遮断)をわざと壊すと、テストが失敗することを確認した。
- `wrangler dev --local --test-scheduled` で、Worker と(ローカルの)D1 が動き、`/status` は鍵なしで401。5日分の時刻を進めたドライランで、毎日1本ずつ(別の文面)を `planned` として記録した。外部への通信はなし。Cron 経路(`/__scheduled`)も200。
- X の OAuth 1.0a 署名が、X 公式ドキュメントの例と同じ値になる。
- 文面18本が、対象プラットフォームごとにリンターを通る(Xにも出せる14本、Threadsだけの4本)。
- 投稿バンクは**全て未承認**(`approvedHash` なし)。承認するまで、実投稿では1本も出ない。

**確認できていないこと(本番に出す前・出したあとの確認事項)**
- **Threads・X の実際の API を一度も呼んでいない**(キー・アカウント・アプリがないため)。投稿・トークン更新・ユーザーID取得のリクエスト形式は、公式ドキュメントの記載(2026-12-03 に読んだ内容)に基づく。**実際に動くかは未確認。** 特に、「所有者を Threads テスターにすれば、App Review なしで投稿できる」は、ドキュメントの文言からの理解。
- Cloudflare 本番(無料プラン)での動作: D1 の本番マイグレーション、Cron の起動、**Threads 公開前の30秒待ちが無料プランの Worker で完了するか**、CPU 10ms に収まるか(PC での計測は、全文面の検査で最大約9ms・以後約2ms。Cloudflare 上では未計測)。
- X の自動化ルールの本文(help.x.com が403で読めなかった)、Threads の補足利用規約・コミュニティガイドライン。
- ステルスマーケティング規制の扱い(自社宣伝に「【PR】」は必須か)。
- リンターは正規表現で、言い換えは見抜けない。**承認の目視が必須。**
- 長期トークンの Cron 更新が、実際に成功すること。

## 8. 運用上の注意
- Threads・X のプロフィールに「自動投稿を含みます」と書く(X の開発者ポリシーの BOT 表示。一般に安全側)。
- 文面の「実機で確認済み/未確認」は、状況が変わったら更新する(例: 実店舗での在庫表示の読み取りを確認したら、文面と `unverified_stock` ルールを見直して、承認し直す)。
- **バンクの本数(重要)**: Threads は1日7回・クールダウン2日なので、18本は約2.6日で一巡し、同じ文面が2.6日おきに繰り返されます。Meta のスパム基準は「低い頻度でも、同じ内容の繰り返しがあれば制限することがある」としているため、**文面を増やすほど安全**です(事実の範囲で、切り口を変えて)。尽きたら「見送り」を記録して止まります(再投稿で埋めない)。
- 販売実績・反響の数字は投稿に書かない(note の禁止事項)。
