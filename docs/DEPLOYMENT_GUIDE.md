# デプロイ手順書(ライセンス認証サーバー)

対象: Stock Assist Mobile のライセンス認証サーバー(Cloudflare Workers + D1)と、販売用 `.user.js` のビルド。
読者: Windows の PowerShell を使う初心者のオーナー。作成日 2026-12-02。

## 0. 先に読んでください

- **検証状況**: このサーバーと手順は、**ローカル環境(自動テスト・ローカルの workerd)でだけ**検証しています。**本物の Cloudflare 上でも、実機の iPhone でも、まだ一度も動かしていません。** 以下の手順にある画面名・コマンドの出力は、Cloudflare 側の更新で変わることがあります。画面の案内と違うときは、画面の案内を優先し、分からなければ止めてください。
- **オーナーの明示的な承認が必要な操作**: Cloudflare アカウントの作成、有料プランへの変更、デプロイ(`wrangler deploy`)、Cloudflare Access の設定。誰かに(AI を含む)代行を頼む場合も、実行前に必ず本人が承認してください。
- **未確認事項(自分で確認してから使う)**
  - note のファイル/ZIP の可否・手数料・規約: https://terms.help-note.com/hc/ja/articles/44943817565465 / https://note.com/terms/seller_creators / https://help-note.com/hc/ja (調査時は 403 で読めませんでした)
  - Cloudflare Access の無料プランの利用人数上限と、無料でもクレジットカードが必要かどうか
  - D1 / Workers 無料枠の1日あたりの上限(書き込み回数など)の最新値
- 全体の進み具合(この表を自分で更新してください)

| 手順 | 内容 | 状態 |
|---|---|---|
| 1 | 鍵の作成(PC内だけ) | **済(2026-12-03、本番用。`license-secrets/prod/`)** |
| 2〜3 | Cloudflare アカウント作成・ログイン | **済(アカウント作成とログインの許可は所有者)** |
| 4〜9 | D1 作成・テーブル作成・秘密の登録・初期データ・デプロイ | **済(結果は `docs/DEPLOYMENT_RESULT.md`。製品の行は `seed/` の2本)** |
| 10 | Cloudflare Access(管理画面の保護) | **未実施**(Zero Trust Free でも支払い方法の登録が必要。所有者の判断待ち)。それまで管理画面は誰も開けない |
| 11 | 販売用ビルド | **ビルド済**(本番URL・本番の公開鍵。`security:scan` 24/24)。販売用ZIPは【要記入】が残っているため未作成 |
| 12 | 公開後の確認 | (a)(b)(c)は済(`verify:deployment` 9/9)。(d)(e)は未実施。(e) の PC 版は `npm run test:prod` で済、iPhone 実機は未実施 |

> 手順中の「ワーカー名」「DB名」は、複数製品で共用するため `assist-license` に変えた(2026-12-03)。本番の結果は `docs/DEPLOYMENT_RESULT.md`。

## 1. 準備(PC の中だけで完結)

Node は開発 PC に導入済みです。プロジェクトのフォルダ(`stock-assist`)で PowerShell を開き、依存パッケージを入れます。

```powershell
npm ci
```

署名用の鍵と、ハッシュ用の値を作ります。

```powershell
npm run license:keys
```

`license-secrets\` フォルダに次の3つができます。

| ファイル | 中身 | 扱い |
|---|---|---|
| `signing-private.jwk.json` | 署名用の**秘密鍵** | **絶対に秘密**。公開・チャット貼り付け・販売ファイルへの同梱をしない。サーバーにだけ登録する |
| `pepper.txt` | キーや IP をハッシュ化するための**秘密の値** | **絶対に秘密**。サーバーにだけ登録する |
| `signing-public.jwk.json` | 署名を確かめるための**公開鍵** | 公開してよい。販売用ファイルに埋め込む |

- 既に鍵があるときは、安全のためスクリプトが上書きを拒否します(上書きすると発行済みのトークンが全部使えなくなるため)。
- **署名鍵だけを作り直す場合(鍵の入れ替え)は、`node scripts/license-keys.mjs <新しい出力先> --signing-only` を使います。** `pepper.txt` は作られません。ペッパーを変えると発行済みの全ライセンスが照合できなくなるため、これまでの `pepper.txt` を使い続けます(13章)。
- `license-secrets\` は `.gitignore` に入っています。**作ったらすぐ13章のバックアップを取ってください。**

## 2. Cloudflare アカウントを作る(未実施 / owner action)

1. https://dash.cloudflare.com/sign-up を開き、メールアドレスとパスワードで登録します(本人が操作。パスワードは自分で入力)。
2. 二要素認証を有効にします(管理画面の保護の土台になります)。
3. プランは**無料のまま**にします。有料プランへの変更は、必要になったときにオーナーが判断します。
4. 登録時にクレジットカードを求められたら、いったん止めて内容を確認してください(未確認事項)。

## 3. wrangler にログインする(未実施 / owner action)

```powershell
npx wrangler login
```

ブラウザが開きます。自分のアカウントでログインし、許可画面の内容を読んでから許可します。

## 4. データベース(D1)を作る(未実施 / owner action)

```powershell
npx wrangler d1 create assist-license
```

出力に `database_id = "xxxxxxxx-xxxx-..."` が表示されます。「設定ファイルに追記しますか」と聞かれたら、**いいえ**(設定は既にあるため)。

## 5. database_id を設定ファイルに書く

`license-server\wrangler.toml` を開き、`[[d1_databases]]` の `database_id`(`00000000-...` のダミー値)を、手順4で表示された値に置き換えて保存します。`database_name` は `assist-license` のままにします。

## 6. テーブルを作る(未実施 / owner action)

```powershell
npx wrangler d1 migrations apply DB --remote --config license-server/wrangler.toml
```

「適用しますか」と聞かれたら `y` と入力します。`0001_init.sql` が適用されます。

## 7. 秘密の値を登録する(未実施 / owner action)

秘密の値は画面に出さず、クリップボード経由で貼り付けるのが安全です。まず秘密鍵をコピーします。

```powershell
Get-Content license-secrets\signing-private.jwk.json -Raw | Set-Clipboard
```

次のコマンドを実行し、「値を入力」と表示されたら**右クリックで貼り付けて** Enter を押します。

```powershell
npx wrangler secret put SIGNING_KEY_JWK --config license-server/wrangler.toml
```

続けて pepper をコピーします。

```powershell
Get-Content license-secrets\pepper.txt -Raw | Set-Clipboard
```

```powershell
npx wrangler secret put PEPPER --config license-server/wrangler.toml
```

最後にクリップボードを空にします。

```powershell
Set-Clipboard -Value ' '
```

- 「Worker がまだ無いので作りますか」と聞かれたら `y`(デプロイ承認の範囲内の操作です)。
- 貼り付けに余計な空白や改行が入らないよう注意してください。**登録した値は Cloudflare から後で読み出せない前提**で、13章のバックアップを必ず取ります。
- `license-server\.dev.vars` は**ローカル検証専用の別の鍵**です。本番には使いません。

## 8. 製品の行を登録する(未実施 / owner action)

製品の行は、リポジトリの `license-server\seed\0001_products.sql` に用意してあります(`stock-assist-mobile` を 1 行入れる SQL)。**1回だけ**実行します(2回実行すると、同じ ID の行が既にあるためエラーになります)。

```powershell
npx wrangler d1 execute DB --remote --file=license-server/seed/0001_products.sql --config license-server/wrangler.toml
```

入ったか確認します(`stock-assist-mobile` の行が1つ出れば成功)。

```powershell
npx wrangler d1 execute DB --remote --command "SELECT id, status, max_installations, features FROM products" --config license-server/wrangler.toml
```

意味: 製品ID `stock-assist-mobile`(販売用ビルドの既定値と同じ)/ 機能 `["assist","demo"]` / 1ライセンスにつき登録できる環境は 1 つ。製品IDを変える場合は、`seed\0001_products.sql` の `id` を変える(または行を足す)とともに、ビルド時の `PRODUCT_ID` も同じ値にします。

## 9. デプロイする(未実施 / owner action)

```powershell
npx wrangler deploy --config license-server/wrangler.toml
```

- 初回は workers.dev のサブドメイン名を決めるよう求められることがあります。**この名前を含む URL が販売ファイルに埋め込まれ、購入者にも見えます。**後で変えるとファイルの作り直しと再配布が必要なので、慎重に決めてください。
- 完了すると `https://assist-license.<サブドメイン>.workers.dev` が表示されます。控えてください(以降 `<URL>` と書きます)。
- この時点では管理画面(`/admin`)は誰も開けません(Access の設定が空のため、安全側に拒否される設計です)。

## 10. 管理画面を Cloudflare Access で保護する(未実施 / owner action)

1. Cloudflare ダッシュボードで Zero Trust(Cloudflare One)を開き、チーム名(`<チーム名>.cloudflareaccess.com`)を決めます。無料プランの上限・カード要否は**ここで確認**してください。
2. Access のアプリケーションを追加し、種類は**セルフホスト(self-hosted)**を選びます。
3. 保護するパスは次の2つ(入力形式、先頭スラッシュの要否は画面の例に従う)。
   - `/admin*`(管理画面)
   - `/api/v1/admin/*`(管理 API)
4. ポリシーは **Allow**、対象は**オーナー本人のメールアドレスだけ**。ログイン方法はワンタイムPIN(メール)などでかまいません。セッション時間は短めを推奨します。
5. **利用者向け API(`/api/v1/license/*`)は絶対に保護しない**でください。保護すると購入者が認証できなくなります。
6. アプリケーションを保存し、次の2つを控えます。
   - チーム名のドメイン(例 `yourteam.cloudflareaccess.com`。`https://` は付けない)
   - Application Audience (AUD) タグ(アプリの概要画面にある長い文字列)
7. `license-server\wrangler.toml` の `[vars]` に書きます。

```toml
[vars]
ACCESS_TEAM_DOMAIN = "yourteam.cloudflareaccess.com"
ACCESS_AUD = "ここに AUD タグ"
```

8. 再デプロイします。

```powershell
npx wrangler deploy --config license-server/wrangler.toml
```

注意(未確認): workers.dev のホスト名に対して、通常のセルフホスト Access アプリを作れるか、または Workers の設定画面にある Access の切り替えを使う形になるかは**確認できていません**。**Cloudflare Access が workers.dev のホスト名を保護できると思い込まないでください。** 後者の場合、ホスト全体が保護されて `/api/v1/license/*` まで巻き込まれるおそれがあります。逆に、管理画面が保護されていない可能性もあります。**オーナーが自分で、次の両方を確かめてください**(12章の (b)(c)(d))。
- 購入者向けの API(`/api/v1/license/*`)が、**ログインなしで**届くこと(届かないと、購入者は認証できません)。
- 管理画面(`/admin`)と管理 API(`/api/v1/admin/*`)が、**ログインなしでは開けない**こと(サーバー側でも Access の JWT を検証するので、Access が効いていなければ 401 になる設計です)。

管理者の変更操作(POST)は、サーバー側で「同じオリジンのページからのものだけ」を受け付けます(CSRF 対策。他のサイトからの操作は 403)。管理画面は、ブラウザでアドレスバーに入れた `<URL>/admin` から開いて使ってください。

## 11. 販売用ファイルをビルドする

PowerShell の**同じウィンドウ**で環境変数を設定します(`<URL>` は手順9の URL。`https://` から。末尾にスラッシュや文字列を付けない)。

```powershell
$env:LICENSE_API_URL = 'https://assist-license.<サブドメイン>.workers.dev'
$env:LICENSE_PUBLIC_JWK_FILE = 'license-secrets\signing-public.jwk.json'
$env:SUPPORT_CONTACT = '【要記入:認証画面に表示するお問い合わせ先の案内文】'
```

- `SUPPORT_CONTACT` は購入者の画面に表示され、ファイルにも埋め込まれます。公開してよい連絡先だけを書いてください。
- 任意で `PRODUCT_ID`(既定 `stock-assist-mobile`)、`DIST_ID`(配布の目印。個人情報は入れない。note で全員に同じファイルを配る運用では、購入者個別の追跡にはなりません)があります。

```powershell
npm run build:release
```

- 成果物は `dist-mobile\StockAssist-Mobile.user.js` です。検証用の `.dev` / `.devlic` の付いたファイルは**販売しないでください**(`.dev` はライセンス認証が無効です)。
- 先頭の `@connect` 行に自分の workers.dev のホスト名が入っていることを確認します。

```powershell
Get-Content dist-mobile\StockAssist-Mobile.user.js -TotalCount 25
```

- 公開鍵ファイルに秘密鍵(`"d"`)が含まれる場合、ビルドは自動で失敗します。
- 環境変数を片付けます。

```powershell
Remove-Item Env:LICENSE_API_URL, Env:LICENSE_PUBLIC_JWK_FILE, Env:SUPPORT_CONTACT
```

- 配布形式(ZIP など)は note の規約確認後に決めます。販売用 ZIP は `npm run pdf`(購入者向け PDF を `release-src\out\` に作る)の後に `npm run package:mobile` で作れます(`StockAssist-Mobile.user.js` と購入者向け文書の9ファイル。開発用ビルドや仮の接続先・localhost・秘密鍵らしき値が見つかると中止します。`--review-only` は体裁確認用で販売できません)。静的チェックは `npm run security:scan` です。
- 実機の iPhone で、保存・暗号鍵・通信が使えるかを先に確かめたいときは、検証用の `StockAssist-LicenseCheck.user.js`(`node scripts\build-mobile.mjs licensecheck`。販売物ではない)を使えます。実機での結果はまだありません。
- 販売ファイルの難読化は解析の手間を増やす補助策で、完全なコピー防止ではありません。

## 12. 公開後の確認チェックリスト(すべて未実施)

PowerShell で確認します。まず URL を変数に入れます。

```powershell
$base = 'https://assist-license.<サブドメイン>.workers.dev'
```

**(a) プリフライト(OPTIONS)が 204 を返す**

```powershell
$r = Invoke-WebRequest -Uri "$base/api/v1/license/challenge" -Method Options -UseBasicParsing; $r.StatusCode
```

**(b) チャレンジ(POST)で nonce が返る**(ログインなしで通ることの確認を兼ねます)

```powershell
$iid = -join ((1..32) | ForEach-Object { '{0:x}' -f (Get-Random -Maximum 16) }); Invoke-RestMethod -Uri "$base/api/v1/license/challenge" -Method Post -ContentType 'application/json' -Body (@{ installationId = $iid; productId = 'stock-assist-mobile' } | ConvertTo-Json)
```

`ok` が True で `nonce` が出れば合格。

**(c) ログインなしの `/admin` が開かない**

```powershell
try { (Invoke-WebRequest -Uri "$base/admin" -MaximumRedirection 0 -UseBasicParsing).StatusCode } catch { $_.Exception.Response.StatusCode.value__ }
```

Access 設定前は 401。設定後はログイン画面へのリダイレクト(302)や 401/403 など、**200 以外**なら合格。200 が返ったら直ちに止めて 10 章をやり直してください。

**(d) Access でログインすると管理画面が開く**: ブラウザで `<URL>/admin` を開き、自分のメールでログインして「ライセンス管理」の画面と「概要」の数字が出るか確認します。

**(e) 通し確認**(オーナー自身の iPhone で)
1. 管理画面の「発行」で、購入参照 `TEST-001` などのテストライセンスを発行し、キーを控える。
2. 販売用ファイルを iPhone に導入(導入手順は別途マニュアル【要記入】)し、キーを入力 → 「認証しました。」が出るか。
3. 別の環境(別端末など)で同じキーを入力 → 「既に別の端末環境で登録されています」の拒否になるか。
4. iPhone の「設定 → ライセンス → 機種変更の手続き(登録を解除)」で解除。
5. 同じキーで再度認証できるか。
6. 確認後、テスト用ライセンスは管理画面で「無効にする」にして記録に残す。管理画面の「詳細」の履歴に、発行・無効化などの操作が、あなたのメールアドレスつきで残っていることも確認する(`admin_issue` など)。
7. (任意)管理画面で「一時停止」→「利用を再開」を試す。停止は端末が次に更新したとき(最大で約6.5時間後)に反映され、停止中の端末は10分おきに確認するため、再開すれば再認証なしで自動的に復帰する設計です(自動テストでは確認済み。実機では未確認)。

## 13. バックアップと鍵の紛失

**今すぐ**: `license-secrets\` を、USB メモリなどの**オフラインの安全な場所**と、パスワードマネージャー等の**暗号化された場所**の計2か所に保存します(クラウドの共有フォルダへ平文で置かない)。

D1 のデータも定期的に書き出せます(中身にはキーのハッシュ・購入参照・連絡先が含まれるため、書き出しファイルも秘密として扱う)。

```powershell
npx wrangler d1 export assist-license --remote --output=backup-license.sql --config license-server/wrangler.toml
```

(未検証。D1 の自動復元機能の保持期間はプランで異なり、未確認です。)

| 失ったもの | 起きること | 対処 |
|---|---|---|
| `signing-private.jwk.json` | 同じ鍵でトークンを署名できなくなる。**新しい鍵**を作ると、古い公開鍵を埋め込んだ配布済みファイルは新しいトークンを検証できない | **`node scripts/license-keys.mjs <新しい出力先> --signing-only`** で署名鍵だけを新規作成(`pepper.txt` は作られない。**サーバーの PEPPER は変えず、これまでの `pepper.txt` を使い続ける**。出力先に既に鍵があると中止するので、新しいフォルダを指定する) → 7章で SIGNING_KEY_JWK だけを更新 → 11章で**再ビルドし、全購入者へ再配布**。購入者は新ファイルでキーを再入力(コード上、同じ端末の入れ替えなら多くは再入力で済む想定ですが、実機では未検証。保存データが消えた場合は管理画面で「登録を解除」が要ります) |
| `pepper.txt` | キーのハッシュが一致しなくなり、**新規認証・機種変更申請ができなくなる**(認証済み端末の更新は署名で行うため、トークンの期間内は続く) | 新しい pepper を作って登録(作り方は INCIDENT_RESPONSE_GUIDE.md の4章)後、**全ライセンスを「キーを再発行」**して購入者へ新キーを送る(平文のキーは保存されていないため復元不可) |
| Cloudflare アカウント | 全て停止 | INCIDENT_RESPONSE_GUIDE.md の 6 を参照 |

## 14. ローカルでの動作確認(Cloudflare を使わない)

`npm run smoke:worker` というコマンドは**定義されていません**。次の手順で行います。

```powershell
npx wrangler d1 migrations apply DB --local --config license-server/wrangler.toml
```

別の PowerShell ウィンドウを開いてサーバーを起動したままにします。

```powershell
npx wrangler dev --local --port 8799 --config license-server/wrangler.toml
```

元のウィンドウで実行します(全項目 PASS なら「すべて合格」と出ます)。

```powershell
node scripts\smoke-worker.mjs
```

## 15. 更新するとき

- サーバーのコードを変えたら、`npx wrangler deploy --config license-server/wrangler.toml` を再実行します。秘密の値は保たれます。
- 管理画面の URL(`/admin`)・認証 API の URL は変えない運用にします(販売ファイルに URL が埋め込まれているため)。
