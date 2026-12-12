# 所有者の作業手順(本番に出すまで)

AI は、アカウント・開発者アプリの作成、キー/トークンの取得、実際の投稿を行いません。ここに書いた作業は、所有者が行います。**キーやトークンは、画面・チャット・ファイル・リポジトリに出さず、`wrangler secret put`(標準入力)か、パイプで登録します。**

作業フォルダは `stock-assist\promo-bot`。コマンドは PowerShell です。

## 0. 順序の全体
1. 投稿バンクを読んで承認する(ここだけでも、ドライランは動く)
2. Cloudflare に D1 と Worker を作り、**ドライランのまま**デプロイする
3. Threads の開発者アプリを作り、トークンを登録する
4. 数日、ドライランの記録を確認する
5. 所有者が「実投稿してよい」と決めたら、実投稿に切り替える
(X は、既定では手動投稿です。自動にするのは有料。`RESEARCH_PLATFORMS.md` の第1章)

## 1. 投稿バンクの確認と承認
```powershell
npm run review:doc      # docs\BANK_REVIEW.md を作り直す(全文面・文字数・リンター結果)
npm run approve         # 1本ずつ表示。事実と違う点・誇張・未確認の内容がなければ y
```
- 確認する点: 事実だけか(実装済み・実機で確認した機能だけを書く) / 購入の成功の保証・架空の実績・公式を装う表現がないか / 実機で未確認の内容を断定していないか(「非公式」「購入の成功は保証しません」の文言は、2026-12-12 から必須ではありません。販売ページ・利用規約に書く)(特に s15 は「未確認」を正直に書く文面。状況が変わったら書き換えて承認し直す)。
- 文面を1文字でも変えると、承認は無効になります(もう一度 `approve`)。
- `products\stock-assist-mobile.json` の `link` に、note の販売ページの URL(`https://note.com/...`)を入れる(公開後)。未設定のうちは、リンク付きの文面は実投稿に出ません(ドライランではダミーのURLで記録されます)。
- `adLabel`(先頭の「【PR】」)は、外してもかまいません(投稿の見た目と、広告表示の考え方の兼ね合い。調査メモの第4章)。

## 2. Cloudflare(無料枠のまま)— **2026-12-03 に実施済み**
(D1 `promo-bot` 作成・マイグレーション・デプロイ・`ADMIN_KEY` の登録まで完了。URL は `https://promo-bot.assist-tools-jp.workers.dev`。`ADMIN_KEY` は `promo-bot.secretsadmin-key.txt` に保存(git の対象外)。**パスワードマネージャーに移して、このファイルは消してください。** 以下は、やり直すときの手順です。)
認証サーバーとは別の Worker・別の D1 です。**有料プランは契約しません。**
```powershell
npx wrangler d1 create promo-bot
```
表示された `database_id` を `wrangler.toml` の `database_id` に貼ります(秘密ではありません)。
```powershell
npm run db:migrate:remote
```
管理用の合言葉(長いランダム文字列)を登録します。画面に出ないよう、標準入力で入れます。
```powershell
node -e "process.stdout.write(require('crypto').randomBytes(32).toString('hex'))" | npx wrangler secret put ADMIN_KEY
```
(合言葉は、パスワードマネージャーに保存してください。あとで `/status` を見るときに使います。)
```powershell
npm run deploy
```
この時点では `DRY_RUN = "true"` なので、**何も投稿されません**(ドライランの記録だけ)。

## 3. Threads の準備(所有者の操作)
画面の表記は Meta の更新で変わることがあります。違う場合は、近い名前の項目を探してください(公式: <https://developers.facebook.com/docs/threads/get-started>)。

**3-1. Threads アカウント**
1. 投稿に使う Threads のアカウントを**公開**にする(非公開だと、権限の許可が90日で切れ、更新できません)。
2. プロフィールに「自動投稿を含みます」と書く。

**3-2. Meta の開発者アカウントとアプリ**
1. <https://developers.facebook.com/> に、Facebook アカウントでログインして、開発者として登録する(無料。電話番号などの確認を求められることがあります。公式ページには要件の記載がなく、未確認)。
2. 「アプリを作成」→ ユースケースで「**Threads API にアクセス**」を選ぶ。アプリ名は何でもよい(例: promo-bot)。
3. 左メニューの「**ユースケース**」から Threads を開き、「カスタマイズ」で権限を追加する: `threads_basic`(必須)と `threads_content_publish`(「追加」ボタン)。
4. 左メニューの「**設定**」(または アプリ設定 > ベーシック)に、次を入れて「保存」:
   - 「**Threads アプリID**」と「**Threads アプリのシークレット**」を、メモしておく(アプリには2組の ID・シークレットがあります。**Threads の方**を使う)。シークレットは他人に見せない。
   - 「有効な OAuth リダイレクト URI」: `https://promo-bot.assist-tools-jp.workers.dev/`(自分の Worker のアドレス。表示するものはなくてよく、ブラウザのアドレス欄に認可コードが出ればよい。**あとで認可のアドレスに書く値と、末尾の / まで完全に同じ**にする)
   - 「認可解除のコールバック URL」と「データ削除リクエスト URL」: 同じ `https://promo-bot.assist-tools-jp.workers.dev/` でよい(開発モードで自分だけが使う間の設定。公開(App Review)するときは、実際に応答する URL が必要。この点の公式の細かい要件は未確認)
5. 「**アプリの役割 > ロール**」→「**ユーザーを追加**(Add People)」→ 役割「**Threads テスター**」に、**自分の Threads アカウントのユーザー名**を入れて送る。
6. Threads のアプリまたはウェブで、「**設定 > アカウント > ウェブサイトの権限**」(Account Settings > Website permissions)を開き、届いている招待を**承認**する。

**3-3. 認可コードを取る(ブラウザ)**
1. 次のアドレスの `<アプリID>` を、3-2 の「Threads アプリID」に置き換えて、ブラウザで開く:
```
https://threads.com/oauth/authorize?client_id=<アプリID>&redirect_uri=https://promo-bot.assist-tools-jp.workers.dev/&scope=threads_basic,threads_content_publish&response_type=code
```
2. 投稿に使うアカウントでログインして、「許可」する。
3. Worker のアドレスに移動し、**JSON のエラー表示(401 など)が出るのは正常**です。**アドレス欄の URL の `?code=...` の部分**が認可コードです(末尾の `#_` はコードの一部ではない)。コードは**1時間・1回しか使えません**。次の 3-4 を、すぐ行ってください。

**3-4. 長期トークン(約60日)にして、そのまま登録**(画面に出ません)
```powershell
node scripts/threads-exchange.mjs | npx wrangler secret put THREADS_TOKEN
```
聞かれたら、順に入力: Threads アプリのシークレット → Threads アプリID → リダイレクトURI(3-2 と同じ) → 認可コード(**アドレス欄の URL を丸ごと貼ってよい**)。「交換できました(有効 60 日)」と出て、続けて「Success! Uploaded secret THREADS_TOKEN」と出れば成功です。
失敗したときは、認可コードが期限切れ(3-3 からやり直し)か、リダイレクトURIが設定と1文字でも違う場合がほとんどです。

以後、トークンは Cron が10日ごとに自動で更新します(失敗は `/status` の recent_events に出ます)。**60日以上、更新できないまま過ぎると、期限切れで、3-3〜3-4 のやり直しが必要です。**

**3-5. 登録できたかの確認**(secret を登録しただけでは、まだ D1 に入っていません。**15分以内の次の Cron** で D1 に取り込まれます。環境によっては、secret が反映されるまで1〜2分かかります)
```powershell
$key = Get-Content .secrets/admin-key.txt
Invoke-RestMethod https://promo-bot.assist-tools-jp.workers.dev/status -Headers @{ Authorization = "Bearer $key" } | Select-Object -ExpandProperty threads_token
```
`present` が True で `expires_at` が約60日先なら完了です。

## 4. ドライランの確認(Threads は日本時間8〜21時台に約2時間おきなので、1日に7行ずつ記録されます)
```powershell
$key = "<ADMIN_KEY>"   # パスワードマネージャーから。ログには残さない
Invoke-RestMethod https://promo-bot.assist-tools-jp.workers.dev/status -Headers @{ Authorization = "Bearer $key" }
```
(URL は、デプロイ結果に表示されたものを使ってください。)
- `mode` が `dry_run`、`recent_posts` に日ごとの `planned`(予定の文面)が溜まる。`today_slots_jst` で、今日の予定時刻が分かる。
- `threads_token.present` が true で、`expires_at` が約60日先。
- X は手動(所有者の決定)。`PLATFORMS = "threads,x"` かつ `DRYRUN_PLATFORMS = "x"` なので、X 用の「今日の文面」が `recent_posts`(platform = x)に記録されます(X への実投稿はしません)。その文面をコピーして、手で投稿してください(先頭の【PR】も含めて、そのまま)。

## 5. 実投稿への切り替え(所有者が「実投稿してよい」と決めたあと)
**この手順は、所有者の明示の許可を受けてから行います。**
1. 承認済みの文面が十分あること、`link` が入っていることを確認する。
2. `wrangler.toml` の `DRY_RUN` を `"false"` にして `npm run deploy`。
3. 実投稿の許可(2つ目の鍵)を入れる:
```powershell
Invoke-RestMethod -Method Post https://promo-bot.assist-tools-jp.workers.dev/live -Headers @{ Authorization = "Bearer $key" } -ContentType "application/json" -Body '{"confirm":"I_APPROVE_LIVE_POSTING"}'
```
4. 最初の投稿は、その日の枠の時刻(`/status` の `today_slots_jst`)に自動で出ます。**最初の1回は、Threads の画面で、実際の投稿を目で確認する。**

## 6. 止めるとき・困ったとき
| やりたいこと | 方法 |
|---|---|
| 今すぐ止める(HTTP) | `POST /halt` に `{"platform":"*","reason":"理由"}` |
| 今すぐ止める(HTTPが使えない) | `npx wrangler d1 execute promo-bot --remote --command "INSERT INTO settings (key,value,updated_at) VALUES ('halt:*','manual',datetime('now')) ON CONFLICT(key) DO UPDATE SET value='manual'"` |
| 一番確実に止める | `wrangler.toml` の `[vars]` に `FORCE_HALT = "true"` を足して `npm run deploy`(または、ダッシュボードで Cron Trigger を削除) |
| 実投稿をやめてドライランに戻す | `POST /live/off` |
| 停止を解除する | 原因を直してから `POST /resume`(`{"platform":"threads"}`) |
| 失敗して止まった | `/status` の `recent_posts`(status = failed の detail)と `recent_events` を見る。**自動では再試行しません**。直したら `/resume`。 |
| 「posting のまま止まっている行」がある | 投稿の途中で Worker が落ちた可能性。Threads の画面で、実際に投稿されたか確認する。**この枠は再試行されません**(二重投稿の防止) |
