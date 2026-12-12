# X への投稿を Buffer 経由にする(任意・初期は無効)

X の直接API(`adapters/x.ts`)は有料(従量課金)。Buffer の公式 API(GraphQL)は Free プランでも使える、と Buffer の公式ドキュメントにあるため、X への投稿の経路として、Buffer を選べるようにした。
**この変更を入れただけでは、何も変わらない。** X は今までどおり `DRYRUN_PLATFORMS="x"`(文面を記録するだけ)で、`X_BACKEND` も未設定。

公式ドキュメント(確認日 2026-12-12): https://developers.buffer.com/ (`reference.html`、`guides/error-handling.html`、`guides/posts-and-scheduling.html`、`examples/create-text-post.html`)。
入口の記事 https://support.buffer.com/articles/using-buffers-api-GtIYIQilz5 は、確認時に HTTP 429 で読めなかった(中身は未確認)。

## 仕組み
- 投稿の時刻・頻度・文面の選び方・承認・リンター・クールダウン・枠の一意制約は、**これまでと同じエンジン**が決める。変わるのは、最後の「送る先」だけ。
- 送るのは、`createPost`(`schedulingType: automatic`、`mode: shareNow`、`needsApproval: false`、`assets: []`)の1回。投稿の予約・キューは Buffer 側では使わない(時刻はこの BOT が決める)。
- `X_BACKEND="buffer"` と書いたときだけ Buffer。それ以外は、これまでの直接API。
- **排他**: `X_BACKEND="buffer"` のときに、X の直接API の資格情報(`X_CONSUMER_KEY` など4つのどれか)が入っていたら、投稿せず、X を停止する(`x_backend_conflict`)。
- **再送しない**: Buffer には冪等キーが無い(公式の資料で確認できなかった)。そこで、
  - 確定した失敗(型付きのエラー、401/403/429、投稿は作られたが公開されていない status): 記録して X を停止。
  - **結果が不明**(通信の失敗・タイムアウト 20 秒・HTTP 5xx・解釈できない応答・`UnexpectedError`): 枠を「投稿中(posting)」のまま残し、`event_log` に `result_unknown` を記録して X を停止。次の起動でも、停止を解除したあとでも、**同じ枠は二度と送らない**(DB の一意制約)。10分たっても「投稿中」のままの行は `/status` の `stuck_posting_rows` に出る。人が Buffer の画面で、その文面が投稿されたかを確かめる。
- `status` が `sending` / `sent` / `scheduled` なら「Buffer が受け付けた」として `posted` にし、`detail` に `buffer_status=...` を残す。Buffer が受け付けたあとの、X への実際の公開は、BOT からは確認していない(Buffer の画面で見る)。

## 設定の手順(所有者の作業。AI はアカウント・キーを作らない)
1. Buffer のアカウントを作り、X のチャンネルをつなぐ(Buffer の画面)。
2. Buffer の Settings → API(https://publish.buffer.com/settings/api)で、API キーを作る。キーは画面にも、チャットにも、出さない。
3. X のチャンネルID を調べる(読み取りだけ。投稿はしない):
   ```powershell
   $env:BUFFER_API_TOKEN = "<API キー>"; node scripts/buffer-channels.mjs
   ```
   `★X` の行の `channelId` を使う(service が `twitter` のもの)。
4. Secret を登録する(値は、プロンプトに貼る。コマンドの引数には書かない):
   ```powershell
   npx wrangler secret put BUFFER_API_TOKEN
   npx wrangler secret put BUFFER_CHANNEL_ID
   ```
5. **X の直接API の Secret(`X_CONSUMER_KEY` など)が入っていないこと**を確認する(`GET /status` の `x_credentials_present` が `false`)。
6. `wrangler.toml` の `[vars]` に `X_BACKEND = "buffer"` を足し、`DRYRUN_PLATFORMS` から `x` を外す(`DRYRUN_PLATFORMS = ""`)。**この2つの変更が、実投稿を有効にする**。
7. まず、ドライランのまま(`DRY_RUN="true"` か `live_ack` なし)デプロイして、`GET /status` で次を確認する: `x_backend: "buffer"`、`buffer_credentials_present: true`、`x_backend_conflict: false`。
8. 実投稿(Threads の実投稿と同じ二重の鍵)は、所有者の「実投稿してよい」のあと。最初の1本は、Buffer の画面と X で、投稿されたことを確かめる。

## 停止する方法(上ほど早い・簡単)
| 目的 | 方法 |
|---|---|
| X だけ、次の枠から止める | `POST /halt` `{"platform":"x"}`(`Authorization: Bearer <ADMIN_KEY>`)。再開は `POST /resume` |
| 全部止める(Threads も) | `POST /halt` `{"platform":"*"}` / `FORCE_HALT="true"` を var か secret に入れる |
| Buffer をやめて X の記録だけに戻す | `DRYRUN_PLATFORMS="x"` にして再デプロイ(実投稿のモードでも、X は記録だけ) |
| 経路を元に戻す | `X_BACKEND` の行を消して再デプロイ(直接API の経路に戻る) |
| 資格情報を消す | `npx wrangler secret delete BUFFER_API_TOKEN`(キーは Buffer の Settings → API でも失効できる) |
| 全体を、ドライランに戻す | `POST /live/off` |

失敗や結果不明のときは、X が自動で停止する(`GET /status` の `halts.x`)。原因を確かめてから `POST /resume`。

## 確認できていること / できていないこと
**テストで確認(偽の Buffer サーバー・自動テスト 35件ほど)**
- リクエストの形(エンドポイント、Bearer、`createPost` の入力項目)と、各種の応答の分類(成功・確定した失敗・結果不明)。
- 結果不明のとき、枠が「投稿中」で残り、停止して、再送しない。解除後も二重に送らない。
- 排他(直接API の資格情報があれば投稿しない)、資格情報の不足、未承認の文面は送らない、ドライランでは外に出ない、Threads への影響なし。
- API キーが、エラーメッセージ・`/status`・リクエスト本文に出ない。

**未確認(本物の Buffer では、まだ一度も動かしていない)**
- 本物の API との疎通。入力の形は、公式の型の定義に合わせた(下記)が、公式の例(`create-text-post`)は `assets` と `needsApproval` を省いていて、型の定義と食い違う。型の定義のとおり、`assets: []` と `needsApproval: false` を送っている。**本物で最初に確かめる点**。
- `mode: shareNow` が、すぐ公開されること(公式の `ShareMode` の説明には書かれていない)。公式の資料は、公開は `Post.status`(`sending` → `sent` / `error`)で確かめる、としている。
- Free プランの1日の投稿数の上限(公式の資料に数字が無い。`dailyPostingLimits` クエリで読める)。この BOT の X は1日1本(`postsPerDay: 1`)。レート制限は Free で15分あたり150リクエスト。
- Buffer 経由の X への投稿が、X の規約・Buffer の規約に反しないか(規約の確認は未了)。

## 公式の型(確認した範囲)
- `createPost(input: CreatePostInput!): PostActionPayload!`。`CreatePostInput` の必須項目: `assets`、`channelId`、`mode`、`needsApproval`、`schedulingType`。
- `ShareMode`: `addToQueue` / `customScheduled` / `shareNext` / `shareNow`。`SchedulingType`: `automatic` / `notification`。`PostStatus`: `draft` / `error` / `needs_approval` / `scheduled` / `sending` / `sent`。X の `Service` の値は `twitter`。
- `PostActionPayload` = `PostActionSuccess | NotFoundError | UnauthorizedError | UnexpectedError | RestProxyError | LimitReachedError | InvalidInputError`(エラーは `MutationError { message }`)。
- 型付きのエラーも、HTTP は 200 で返る。レート制限だけ 429(`Retry-After` あり)。
