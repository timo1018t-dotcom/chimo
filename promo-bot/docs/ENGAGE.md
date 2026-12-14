# 引用・返信(engage)

Threads で「メロジョイ」の人気投稿を探して、承認ずみの文面で、引用または返信する。Cron(15分ごと)の中で動く。通常の投稿とは別に、止められる。

## 動き
1. ゲート(ネットワークを使う前): 日本時間の時間帯(`engage.windows`) / 1日の上限(`maxPerDay`、絶対の上限は10) / 最短間隔(`minIntervalHours`) / 停止中でない。
2. 使える文面: 承認ずみ(`scripts/approve-engage.mjs`) + リンター通過。なければ、何もしない(検索もしない)。
3. 検索: `GET /keyword_search`(`search_type=TOP` = 人気順)。**Meta の `threads_keyword_search` の承認が必要**。未承認だと、自分の投稿しか返らず、断られたら3時間、検索を止める(event_log に `engage_search_error`)。
4. 絞り込み: 自分の投稿・返信・引用投稿・古い投稿(`maxPostAgeHours`)・除外した相手(`skipAuthors`)・除外する話題(`skipTextPatterns`: 転売など)・自分の記事のリンク入りは、選ばない。同じ投稿には1回だけ(DBの一意制約)。同じ相手には `authorCooldownDays` のあいだ続けない。
5. 文面: 直近に使っていないものから選ぶ。引用は `quote_post_id`、返信は `reply_to_id`。トピックタグは付けない。
6. 失敗したら、再試行しない。engage だけを止める(`halt:engage`)。通常の投稿は止めない。

## 二重の鍵
- 全体が live(`DRY_RUN="false"` + `live_ack`) **かつ** 環境変数 `ENGAGE_LIVE="true"`。どちらかが欠けると「planned」の記録だけ(実投稿しない)。
- `ENGAGE_LIVE` は、`wrangler.toml` の `[vars]` に書いて、デプロイする。

## 管理
- `GET /engage`: 状態(有効・実投稿の鍵・停止・直近15件・文面の承認)。
- `POST /engage/halt` / `POST /engage/resume`: engage だけを止める・再開する。
- 全体の停止(`/halt`・`FORCE_HALT`)や Threads の停止は、engage も止まる。

## 設定(`products/*.json` の `engage`)
`enabled` / `queries` / `searchType` / `maxPerDay` / `minIntervalHours` / `windows` / `authorCooldownDays` / `maxPostAgeHours` / `skipAuthors` / `skipTextPatterns` / `texts`。

## 未確認
- 実際の検索・引用・返信の動作は、本物の Threads では未確認(テストは偽の API)。
- 現在のトークンが `threads_keyword_search` の権限を持つかは、未確認。権限の追加と、Meta 側の承認の申請は、所有者の作業。
- 人気順(TOP)が「いいねの数」の順かは、資料に明記なし。
- 規約: 知らない相手への、宣伝つきの自動の引用・返信は、スパムとして扱われ、アカウントが制限される可能性がある(所有者が理解のうえで運用)。上限・間隔・クールダウンは、そのための歯止め。
