# 毎日の運用手順(定期タスクが読む)

場所: `C:\Users\MasakiNarita\Documents\platform-tools\stock-assist`(以下 `stock-assist`)。作業は `promo-note/` の中。
目的: note に、Stock Assist Mobile の販促の無料記事を1日1本、**下書きまで**作る。公開は所有者が押す(settings.json の mode が "draft" の間)。

## 守ること(破らない)
- パスワード・確認コード・ライセンスキーを入力しない。ログイン画面や CAPTCHA が出たら、そこで止めて、所有者に知らせる。避けない。
- 公開ボタン(「公開に進む」→「投稿する」)を押さない。押してよいのは、settings.json の mode が "publish" で、所有者が公開を許可したときだけ(いまは "draft")。
- git にコミットしない。
- 販売記事・有料記事・ほかの記事を、編集・削除しない(新しい下書きを作るだけ)。
- 無料版・無料体験・体験キーを、記事に書かない(1日体験は廃止。無料版は、提供開始が決まったと元のセッションから知らせが来るまで書かない。未実装・未提供の機能は広告しない)。デモ(練習用の模擬ストア)の話は、これまでどおり書いてよい。
- 一度に作る下書きは1本。FACTS.md にない数字・事実を書かない。店名・ロゴ・商品を出さない。購入の成功を約束しない。

## 毎回の手順
1. `promo-note/settings.json` を読む。`enabled` が false なら、何もせず終了(posted.log に「休み(停止中)」)。
2. `promo-note/posted.log` を読み、今日の日付(日本時間)の行が既にあれば、何もせず終了(二重投稿の防止)。
3. 溜まり具合の確認: Claude in Chrome で新しいタブを開き `https://note.com/notes` を読む(`get_page_text`)。ログイン画面になったら、止めて所有者に知らせて終了(posted.log に「休み(note にログインしていない)」)。
   - 一覧の「下書き」の件数を数える。`max_pending_drafts`(3)以上なら、今日は作らない(posted.log に「休み(下書きが溜まっている。所有者の確認待ち)」)。所有者への知らせにも書く。
4. `promo-note/TOPICS.md` から、状態が「未」の一番上のネタを選ぶ。なければ、`FACTS.md` の C に、posted.log の最後の記事より新しい記録があるかを見て、あれば「実機の記録」として1本。どちらもなければ投稿しない(posted.log に「休み(新しい情報なし)」)。所有者に、ネタが尽きたと知らせる。
5. `promo-note/FACTS.md`、`TEMPLATE.md`、直近の記事(`promo-note/drafts/` の新しい順に2本)を読み、`promo-note/drafts/YYYY-MM-DD_<ネタID>.md` を書く。直近の記事と同じ話・同じ言い回しの繰り返しにしない(「新しい情報」を必ず1つ)。写真を使うネタで、`promo-note/photos/` に該当の写真が届いていれば `header_photo:` に指定。届いていなければ、写真なしで書く(写真の欄が「P?」のネタは、本文に写真がなくても成り立つように書く)。
6. `node promo-note/lint.mjs promo-note/drafts/<ファイル>.md`(stock-assist で実行)。NG が出たら直して、OK になるまで繰り返す(3回直しても OK にならなければ、下書きを作らず、所有者に知らせて終了)。
7. `node promo-note/header/render.mjs promo-note/drafts/<ファイル>.md` で見出し画像を作る(`<ファイル>.header.png`)。
8. `node promo-note/to-html.mjs promo-note/drafts/<ファイル>.md` の出力(title / html)を使う。
9. note に下書きを作る(Claude in Chrome):
   1. 新しいタブで `https://note.com/notes/new` を開く(`https://editor.note.com/notes/<key>/edit/` に移る)。
   2. `javascript_tool` で、タイトル欄(`textarea`)に title を、`HTMLTextAreaElement` の value setter で入れて `input` イベントを送る。本文(`.ProseMirror`)には、`DataTransfer` に html を入れた `paste` イベントを送る(見出し・箇条書き・リンクが正しく入る。実機で確認済み)。
   3. 見出し画像: `find` で「画像を追加」ボタン(ref)を `computer` の left_click → `javascript_tool` で「画像をアップロード」ボタンの `click()` → `input[type=file]` が現れるので `find` で ref を取り、`file_upload` に `<ファイル>.header.png` の絶対パスを渡す → 切り抜きの画面の「保存」をクリック。
   4. 「下書き保存」をクリック(`find` で ref を取る)。
   5. **確認**: `read_network_requests`(urlPattern `note.com/api`)で `draft_save` の POST が 201 になったこと。そのあと、別タブで同じ編集 URL を開き直して、タイトル・本文の文字数・見出し画像があること(`img` の src に `rectangle_large`)。`https://note.com/notes` で、一覧に「下書き」として出ていること。
   - 既知のくせ: タイトル欄に `type` で打つと、途中の文字が落ちることがある(「12時の」が消える等)。タイトルは setter で入れ、保存のあとに必ず読み直す。違っていたら、直して、もう一度保存して確認する。
   - 保存したあと、編集タブに「ページを離れますか?」の表示が出ることがある。下書きは保存済みなので、確認したあと `navigate` の `force: true` で閉じてよい。
10. 後片付け: 自分が開いたタブを閉じる。`posted.log` に1行足す(`日付 | ネタ | 下書き(所有者の確認待ち) | タイトル | 編集URL`)。`TOPICS.md` のそのネタの状態を「下書き済み YYYY-MM-DD」にする。
11. 所有者への知らせ(最後のメッセージ): 「今日の下書きを作りました。タイトル: ○○。note の『記事』→『下書き』で確認して、よければ公開してください。」と、**note の編集URL(`https://editor.note.com/notes/<key>/edit/` を、リンクにせず全文、毎回、メッセージの先頭近くに)**。所有者の指示(2026-12-12): URL は都度貼る。公開済みの記事なら、公開URL(`https://note.com/famous_turkey257/n/<key>`)も添える。FACTS.md にない数字や、判断に迷った点があれば書く。

## 失敗したとき
- どこかで失敗したら、同じことを繰り返し試さない(2〜3回まで)。途中まで作った下書きが note に残っていれば、タイトルを含めて所有者に知らせる(消さない)。posted.log に「失敗(理由)」を書く。
- Chrome が応答しない・拡張機能がつながっていない: 何もせず、所有者に「Chrome がつながっていないので、今日は作れませんでした」と知らせる。

## 公開してよい状態(mode: "publish")について
いまは未実装・未検証です。所有者が「公開まで任せる」と言ったときに、公開の画面(ハッシュタグ・投稿の確認)の手順を実機で確かめてから、この手順に追加します。それまで、公開ボタンは押さない。
