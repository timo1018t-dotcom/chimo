# Stock Assist — Claude への指示(GitHub で動くときも、手元で動くときも共通)

## このリポジトリ
- Stock Assist Mobile: MellojoyJapan(Shopify)向けの、iPhone の Safari + Userscripts で動く非公式の購入補助スクリプト。note で販売。
- 今の仕様は `docs/SPEC_CURRENT.md`。無料版は `docs/FREE_TIER.md`。版ごとの変更は `CHANGELOG.md`。版の決まりは `docs/VERSIONING.md`。
- 依頼は、所有者が ChatGPT を入口にして GitHub の Issue で出し、「@claude 」で始まるコメントで Claude を動かす(`.github/workflows/claude-handoff.yml`)。依頼の文が所有者の要件。分からない点・決めることがあれば、勝手に決めずに Issue のコメントで質問する。

## 返し方
- 変更は、新しいブランチで作り、プルリクエストにする。`main` に直接入れない。
- Issue には、日本語で、専門用語を避けて、何を変えたか・確かめたこと・確かめていないことを書く。
- 所有者は日本語話者。

## してはいけないこと
- 本番へのデプロイ(`wrangler deploy` など)、本番のデータベースの変更、note・SNS への投稿・公開。これらは所有者が手元で承認して行う。
- 秘密(鍵・トークン・パスワード)をリポジトリに書くこと。`license-secrets/` はリポジトリに入れない。
- お店のアクセス制限・順番待ち・CAPTCHA・購入数の制限を避ける・回避する仕組み。制限に当たったら止まる、を変えない。
- 本物のお店(www.mellojoyjapan.com など)にアクセスするテストや計測。テストは模擬のお店だけで行う。
- お店への通信の量・頻度を増やす変更を、依頼に明記が無いまま入れること。
- 依頼に無い改善や運用ルールを、必須の要件として足すこと(提案は Issue のコメントで)。

## 確かめ方
- 型の確認: `npx tsc --noEmit`
- 単体テスト: `npx vitest run`
- 画面のテスト(Playwright): `npm run build:mobile` のあと `npx playwright test -c playwright.mobile.config.ts`(GitHub 上で動かない場合は、動かなかったと書く)
- 配る版を作るときは版を上げる(`package.json`、`release-src/` の文書、`CHANGELOG.md`、`release-src/更新履歴.txt`、`docs/VERIFICATION_MATRIX.md`、`src/mobile/ui/app.ts` の `CHANGELOG`)。配布物の作成・公開は所有者が手元で行う。
