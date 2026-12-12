# 本番の認証サーバー 設置結果 (DEPLOYMENT_RESULT.md)

設置日: 2026-12-03(JST)/ 確認できたことだけを書きます。**書いていないことは、確認できていません。**

## 1. 設置したもの
| 項目 | 内容 |
|---|---|
| 認証サーバーのURL | `https://assist-license.assist-tools-jp.workers.dev`(Cloudflare Workers。無料プラン) |
| 管理画面のURL | `https://assist-license.assist-tools-jp.workers.dev/admin`(Cloudflare Access で保護。ログインしていないと、Access のログイン画面へ 302。許可されたメールにワンタイムPINが届く) |
| データベース | Cloudflare D1 `assist-license`(APAC。ID は `license-server/wrangler.toml`) |
| 製品 | `stock-assist-mobile`(有効)/ `ticket-assist-mobile`(無効。将来用。有効にするまで認証を受け付けない) |
| 秘密の値 | 署名鍵(`SIGNING_KEY_JWK`)とペッパー(`PEPPER`)を Worker の secret に登録。**本番用に新規生成**(保存先 `license-secrets/prod/`。テスト用の鍵・ペッパーは使っていない。公開鍵の比較で別物と確認) |
| ログイン権限 | wrangler のログインは、アカウント・ユーザー情報の読み取りと Workers・D1 の書き込みだけに絞った(請求の権限は与えていない) |
| プレビューURL | 無効化(`preview_urls = false`)。Access で保護するホスト名の抜け道を作らないため |

### workers.dev の名前について
アカウント作成時に、メールアドレス由来の名前が自動で付いていたため、購入者向けファイルに入る前に `assist-tools-jp` へ変更した(2026-12-03)。この名前を変えると、販売ファイルの作り直しと再配布が必要になる。

### 複数製品で使う仕組み
- 製品ごとに、価格・登録可能数・機能を `products` の行で設定する(`license-server/seed/`)。
- トークンには製品IDが入り、クライアントは自分の製品IDと違うトークンを受け付けない(コード `src/license/client/client.ts`)。Stock Assist のライセンスで Ticket Assist は使えない。
- 署名鍵とペッパーは全製品で共通。公開鍵は全製品のビルドに同じものを埋め込む。
- Ticket Assist Mobile を有効にするとき: `UPDATE products SET status = 'active' WHERE id = 'ticket-assist-mobile';` を本番D1に実行し、ビルドの `PRODUCT_ID=ticket-assist-mobile` を指定する。

## 2. 確認できたこと(本番で実際に実行)
| 確認 | 結果 |
|---|---|
| `npm run verify:deployment`(9項目) | **9/9 合格**(CORS プリフライト・チャレンジ発行=Worker と D1 の動作・入力検証・不正ナンス拒否・未知ルート404・GET 405・管理画面と管理APIがログインなしで 401) |
| `npm run test:prod`(PC から本番に対する通し確認) | **合格**。テスト用ライセンスを本番D1に直接作る → 端末Aが認証 → 端末Bは拒否 → Aの更新(チャレンジ・署名) → Aの登録解除 → Bが認証 → Bの解除は「30日に1回」の制限で断られる(期待どおり) → テスト行を削除 |
| 後片付け | 本番D1の `licenses` / `installations` / `activation_events` / `rate_limits` が 0 件(`products` は 2 件)であることを確認 |
| 販売用ビルド(本番URL・本番の公開鍵) | `dist-mobile/StockAssist-Mobile.user.js`(難読化)を作成。`@connect` は本番のホスト1つだけ。`npm run security:scan` **24/24 合格** |
| 実機検証用スクリプト | `dist-mobile/StockAssist-LicenseCheck.user.js` に本番URLを埋め込み(入力欄の初期値と `@connect`) |

最初のデプロイ直後は HTTP 500(Cloudflare の 1101)が数分続いたが、secret を登録し直した後に解消した。原因(反映待ちか、secret の登録経路か)は**特定していない**。

## 2b. Cloudflare Access(管理画面の保護)— 2026-12-03 設定・確認
- Zero Trust Free($0/月・50人まで)を有効化。**登録時に支払い方法と請求先住所が必要だった**(所有者が自分で登録。同意文に「無料の上限を超えた利用分を請求する」とある)。
- Access アプリ `assist-license admin`(セルフホスト型)。保護する宛先は2つだけ: `assist-license.assist-tools-jp.workers.dev/admin*` と `…/api/v1/admin/*`。ポリシー `owner-only` = Allow、対象はメールアドレス1つ(Cloudflare アカウントのメール)。ログイン方法はワンタイムPIN。
- Worker 側の設定(`license-server/wrangler.toml`、秘密ではない値): `ACCESS_TEAM_DOMAIN = calm-resonance-2a8e.cloudflareaccess.com`、`ACCESS_AUD`(アプリの AUD タグ)。Worker 自身も Access の JWT を検証する(二重の防御。Access が外れても、JWT がなければ 401)。
- **分離の確認(ログインなし、本番で実行)**:
  - `/admin`、`/admin/`、`/Admin`、`//admin`、`/admin%2e`、`/api/v1/admin/stats`、`/api/v1/Admin/stats`、`/api/v1/%61dmin/stats` → すべて 302(Access のログイン画面へ)
  - 偽の `Cf-Access-Jwt-Assertion` ヘッダ付きの `/api/v1/admin/stats` → 302(通らない)
  - `/api/v1/license/challenge`(POST)→ 200、`/api/v1/license/activate`(OPTIONS)→ 204 = **購入者向け API は保護されていない**
  - `verify:deployment` 9/9 合格、`test:prod` 合格(Access 設定後)
- **許可したメールで管理画面にログインして開けた**(所有者が確認、2026-12-03。ワンタイムPIN)。
- **まだ確認していないこと**: 管理画面の「発行」「無効にする」の実操作。

## 2c. 認証ログの自動削除(2026-12-03 追加・本番反映済み)
- 毎日 03:17(日本時間)に Cron(`17 18 * * *` UTC)で `purgeExpired()` が走り、**180日を過ぎた認証ログ(`activation_events`)を削除**し、対応済みの機種変更申請の「状況・連絡先」を空にする。古いレート制限・期限切れのチャレンジも消す。
- 残すもの: 管理者の操作の記録(`admin_*`)、ライセンス、登録、購入の記録(サポートと管理に必要なため)。
- 確認: 単体テスト(179日後は消えず、181日後に消える、2回目は何も消さない)に合格。ローカルの workerd で、スケジュール実行が動くことを確認。本番へデプロイして、Cron の登録(`schedule: 17 18 * * *`)を確認。**本番での最初の自動実行(次の 03:17 JST)は、まだ確認していない**。

## 3. まだできていないこと
- **iPhone 実機での本番認証テスト**: PC からの通し確認は済んだが、実機の Safari + Userscripts から本番サーバーへ通信できるか(`GM.xmlHttpRequest`・`@connect`)は未確認。検証1(LicenseCheck)の「通信」の行で確認する。
- 本番のデータのバックアップは未取得。

- 管理画面にログインして開けることの確認(所有者)。
- 無料枠を超えた場合の請求を防ぐため、Cloudflare の通知設定(Billing の使用量アラート)の確認(所有者。任意)。

## 4. ライセンスの発行(管理画面が使えない場合の代替)
```powershell
npm run license:issue -- --product stock-assist-mobile --ref note-<購入の参照> --note "メモ"
```
- 本番D1に直接書く。キーは**その画面に1回だけ**表示される(保存されるのはハッシュだけ)。
- 管理画面を使わないため、操作したのが誰かは「cli」としてだけ記録される。**管理画面が使えるようになったら、そちらに移行する。**

## 5. 費用(無料枠のまま)
- Workers 無料プラン・D1 無料プランで稼働中。**有料プランは契約していない。**
- Zero Trust Free は $0/月(50人まで)。支払い方法の登録が必要。
- 詳細な試算は `docs/INFRA_COST_REPORT.md`。無料枠の上限値は変わることがあるため、Cloudflare の最新の表示で確認する。

## 6. 鍵のバックアップ(重要)
`license-secrets/prod/` の `signing-private.jwk.json` と `pepper.txt` は、**Cloudflare から後で読み出せません**。USB メモリなど**オフラインの安全な場所**と、**パスワードマネージャー**の2か所に保存してください(手順は `DEPLOYMENT_GUIDE.md` の13章)。失うと、鍵の入れ替えと全購入者への再配布が必要になります。

## 7. 製品の追加: ちいかわマーケット版(2026-12-12、所有者の承認あり)
- `license-server/seed/0003_products_stock_assist_chiikawa.sql` を本番 D1 に1回実行(1行追加・ほかの行は変わらない)。
- 登録の内容: `stock-assist-chiikawa` / 「Stock Assist Mobile(ちいかわマーケット版)」/ **status = inactive** / 版 1.0.0 / 登録できる環境は1つ / 機能 `["assist","demo"]`。
- **無効のまま**なので、このキーの発行・認証はまだできない。有効にするのは、所有者の承認のあと:
  `npx wrangler d1 execute DB --remote --command "UPDATE products SET status = 'active' WHERE id = 'stock-assist-chiikawa'" --config license-server/wrangler.toml`
- Worker のデプロイ・秘密の変更はしていない。
- **同日、所有者の承認で有効にした**(`status = active`。1行だけ変更・ほかの行は変わらない)。キーの発行: `npm run license:issue -- --product stock-assist-chiikawa --ref note-<購入の参照>`。
