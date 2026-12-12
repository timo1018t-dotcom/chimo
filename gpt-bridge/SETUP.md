# ChatGPT を入口にして、Claude に依頼する仕組み 設定手順

```
あなた ──話す──▶ ChatGPT(専用の GPT「Stock Assist 開発窓口」)
                    │ あなたの OK のあと、GitHub に依頼(Issue)を出し、「@claude 」で始まるコメントを書く
                    ▼
               GitHub(chimo)── Claude が作業 ──▶ 変更案(プルリクエスト)と、Issue へのコメント
                    ▲
ChatGPT が返事と変更案を読んで、あなたに説明する
```

- Claude が動くのは、あなたのアカウント(timo1018t-dotcom)が書いた、「@claude 」(半角スペースつき)で始まるコメントだけ(GitHub の `.github/workflows/claude-handoff.yml`。Codex で作って取り込み済みのもの)。
- Claude は変更案を出すだけ。取り込み(マージ)・本番へのデプロイ・note の公開は、あなたが行う(手元の Claude に頼んでもよい)。
- 費用: Claude の作業は、あなたの Claude のプランの利用分。GitHub Actions は非公開リポジトリだと月2,000分まで無料。

---

## 1. Claude のトークンを作って、GitHub に登録する(あなたの作業)
1. PowerShell で、`claude` コマンドを入れる(Anthropic 公式のインストーラー):
   ```powershell
   irm https://claude.ai/install.ps1 | iex
   ```
2. PowerShell を開き直して、トークンを作る(ブラウザでログイン):
   ```powershell
   claude setup-token
   ```
3. 出てきたトークンを、GitHub の chimo →「Settings」→「Secrets and variables」→「Actions」→「New repository secret」で登録する。
   - Name: `CLAUDE_CODE_OAUTH_TOKEN`
   - Secret: 出てきたトークン
   - **チャット(Claude・ChatGPT)には貼らない。**

## 2. Claude の GitHub アプリを入れる(あなたの作業)
- https://github.com/apps/claude を開き、「Install」→ **「Only select repositories」で chimo だけ**を選ぶ。

## 3. ChatGPT 用の鍵(GitHub のトークン)を作る(あなたの作業)
GitHub の「Settings」→「Developer settings」→「Personal access tokens」→「Fine-grained tokens」→「Generate new token」
- Token name: `chatgpt-stock-assist`
- Expiration: 90 days など(切れたら作り直す)
- Repository access: **Only select repositories → chimo だけ**
- Permissions(Repository permissions):
  - Issues: **Read and write**
  - Pull requests: **Read-only**
  - Contents: **Read-only**
  - Metadata: Read-only(自動)
- 作ったトークンは、次の 4 で ChatGPT の画面に直接入れる。チャットには貼らない。

## 4. ChatGPT で専用の GPT を作る(あなたの作業)
ChatGPT →「GPT」→「作成する」→「構成」
1. 名前: `Stock Assist 開発窓口`
2. 指示(Instructions): このフォルダの `GPT_INSTRUCTIONS.md` の中身を貼る。
3. 「アクションを作成する」:
   - スキーマ: このフォルダの `openapi.yaml` の中身を貼る。
   - 認証:「API キー」→ 認証の種類「Bearer」→ API キーに 3 のトークンを入れる。
   - プライバシーポリシーの URL を求められたら: `https://docs.github.com/site-policy/privacy-policies/github-general-privacy-statement`
4. 公開範囲は **「自分だけ」**。保存。
5. (任意)「ナレッジ」や GitHub のコネクタで、chimo の `docs/SPEC_CURRENT.md` などを読めるようにすると、依頼の整理が正確になる。

## 5. ためす
1. 作った GPT に「テストです。README の一番下に『(テスト)』と1行足す依頼を出して」と話す。
2. GPT が下書きを見せるので「OK」→ GitHub に Issue ができる。
3. 数分で、Claude が Issue にコメントし、変更案(プルリクエスト)ができる。GitHub の chimo の「Actions」タブで動いている様子が見える。
4. GPT に「返事を見て」と言うと、内容を説明してくれる。
5. テストの変更案は、取り込まずに閉じてよい。

## うまく動かないとき
- 「Actions」タブで、赤い × の実行を開くと理由が出る。
  - `CLAUDE_CODE_OAUTH_TOKEN` が無い → 1 をやり直す。
  - 動かない(実行が出ない)→ コメントが「@claude 」(半角スペースつき)で始まっているか、あなたのアカウントで書かれたか(3 のトークンがあなたのものか)を確かめる。Issue の本文に書いただけでは動かない。
- GPT が「権限がない」と言う → 3 の Issues が「Read and write」になっているか、chimo を選んでいるか。

## 止めたいとき
- GitHub の chimo →「Actions」→「Claude Code handoff」→「…」→「Disable workflow」。
- または 3 のトークンを削除する(GPT から依頼を出せなくなる)。
