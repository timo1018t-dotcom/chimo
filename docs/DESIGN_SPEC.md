# Stock Assist Mobile 設計書・仕様書(v1.3.0 時点)

> 購入の流れ(高速モード・直接チェックアウト・データ版の確認など、v1.4.x の内容)は、[PURCHASE_FLOW_SPEC.md](PURCHASE_FLOW_SPEC.md)(v1.4.9 時点)が新しい内容です。食い違うときは、そちらを正としてください。

作成日: 2026-12-06(同日、v1.2.0 に更新) / 検証の状況は [VERIFICATION_MATRIX.md](VERIFICATION_MATRIX.md)、版の管理は [VERSIONING.md](VERSIONING.md) / 対象: iPhone 向けユーザースクリプト「Stock Assist Mobile」(販売名)とその認証サーバー
読者: 保守する開発者、設計の内容を確認したい所有者

この文書は、実装(コードとテスト)を読んで書き起こした、**現時点の設計と仕様**です。
以前の `ARCHITECTURE.md`(設計)と `REQUIREMENTS.md`(要件)は 2026-12-02 の内容で、「本番のお店の自動機能は全部オフ」という前提で書かれています。
v1.1.0 で、その前提が変わりました(本書 4章)。両者が食い違うところは、**本書が新しい**ものとして読んでください。

状態の凡例: 【実装済み】コードとテストがある / 【未確認】実機・本物のお店では確認していない / 【未実装】

---

## 1. 目的と範囲

### 1.1 目的
限定商品の販売開始(毎日 12:00 JST にお店が在庫を更新)を見逃さず、買う流れを速く進めるための、**非公式の購入支援ツール**。対象のお店は MellojoyJapan(Shopify)。

### 1.2 提供するもの
| 機能 | 既定 | 説明 |
|---|---|---|
| カウントダウン・通知(画面内、音、振動、端末通知は補助) | 常に有効 | 販売開始の N 分前と、開始時刻にお知らせ |
| 表示の補助 | 常に有効 | 利用者が開いている商品ページの在庫表示を読み取り、通知 |
| デモ(模擬ストア) | 常に有効 | アプリ内の仮想ストアで、購入の流れを 9 種類の場面で練習。本物のお店にはアクセスしない |
| **自動購入(v1.1.0)** | **オフ** | 利用者が設定でオンにしたときだけ。商品を探す・種類を選ぶ・カート(または今すぐ購入)・チェックアウト画面まで |
| ライセンス認証 | 常に有効(販売用ビルド) | 1 ライセンス = 1 端末環境 |

### 1.3 やらないこと(どの設定でも)
- 支払いの確定、お名前・住所・カード情報の入力
- CAPTCHA、アクセス制限、順番待ち、購入数量の制限を避けること(検出したら止まる。順番待ちは、そのまま待つ)
- 登録した商品・お店のトップ/一覧ページ以外への、自動の再読み込みやアクセス
- 購入の成功の保証

### 1.4 動作環境
iPhone + Safari + Userscripts アプリ(App Store、開発者 Justin Wasack)。iOS 15.1 以上と表記(Userscripts の説明に基づく)。実機で確認したのは iPhone 16 Pro(iOS 27.2.1)のみ。Android・iPad・Safari 以外は対象外。

### 1.5 規約上の位置づけ
お店の利用規約(Section 12)は、クロール(自動巡回)を禁止し、自動化ツールを許可する記載もない。運営者の書面許諾も確認できていない。
そのため、**自動購入は利用者が自分の責任でオンにする機能**とし、画面・同梱文書・販売記事・利用許諾に、規約に反する可能性と利用者の責任を明記している。所有者(販売者)は、この方針を理解したうえで v1.1.0 に追加した(2026-12-03 の指示)。

---

## 2. システム構成

```
利用者の iPhone(Safari + Userscripts)
  └─ StockAssist-Mobile.user.js(単一ファイル、販売用は難読化)
       ├─ UI(Shadow DOM のパネル)        src/mobile/ui/app.ts
       ├─ 実行基盤(通知・音・アラーム)     src/mobile/runtime/runtime.ts
       ├─ 状態の保存(GM → localStorage)   src/mobile/storage/kv.ts, kvArea.ts
       ├─ 共有コア(Chrome 拡張と共用)
       │    ├─ 判断 decide()               src/core/flow.ts   ← 安全の中核(純粋関数)
       │    ├─ ページ上の実行役 Controller   src/content/controller.ts
       │    ├─ Service / Store              src/background/service.ts, src/storage/store.ts
       │    └─ アダプター(お店ごとの処理)    src/adapters/mellojoy.ts, mock.ts
       └─ ライセンスクライアント             src/license/client/
                  │ HTTPS(認証のときだけ)
                  ▼
認証サーバー(Cloudflare Workers + D1、無料枠)  src/license/server/
  管理画面は Cloudflare Access(メール OTP)で保護
  https://assist-license.assist-tools-jp.workers.dev
```

- 通常動作中の外部通信は、ライセンス認証だけ(`@connect` は認証サーバーのホスト 1 つ)。
- PC 用 Chrome 拡張(MV3)も同じコアを使うが、**凍結・保守対象**。自動購入の設定画面は持たない(= 実質オフ)。ライセンス認証は未組み込み。

### 2.1 設計の原則
1. **判断は純粋関数**(`decide()`)。DOM にも `chrome.*` にも依存しない。安全の規則はここに集める。
2. **お店固有の処理はアダプターに閉じ込める**。アダプターは「使ってよい機能(capabilities)」を宣言し、許可のない機能は実行の経路に乗らない。
3. **`Service` / `Store` / `Controller` を拡張とユーザースクリプトで共用**。`chrome.*` に依存する部分だけを注入する。
4. **不明な状態では、安全側に止まる。** 在庫を推測で「あり」にしない。

---

## 3. 主要な型(`src/types/index.ts`)

```ts
interface Product {
  id: string; name: string; url: string;
  quantity: number;            // 希望数量 1〜99
  maxPrice: number | null;     // 1点あたりの価格上限(円)。null = 上限なし
  enabled: boolean;
  titleKeyword?: string;       // v1.2.0: 一覧から商品を探す言葉(例: 大福)。v1.3.0: 1行に1つ(複数可)、上が優先、どれか1つを含む商品を開く
  optionKeywords?: string[];   // v1.1.0: 選びたい種類の言葉(上が優先、最大10)
}
interface Settings {
  saleTime: string;            // "HH:mm" JST
  days: number[]; leadMinutes: number;
  notifyLead: boolean; notifyStock: boolean; soundEnabled: boolean;
  autoPurchase?: boolean;      // v1.1.0: 既定 false
}
type PageKind = 'product' | 'listing' | 'cart' | 'checkout' | 'queue' | 'payment' | 'login' | 'blocked' | 'error' | 'unknown';
interface PageSnapshot { kind; productKey?; title?; stock?: 'in'|'out'|'ended'|'unknown';
  price?; maxPerOrder?; cartQuantity?; cartHasOther?; total?; links?: {href,text}[]; ... }
interface Capabilities { autoMonitor: boolean; autoCart: boolean; autoCheckout: boolean }
```

`CtxResponse`(Controller が Service から受け取る実行状態)に、`autoPurchase`(設定の値)が加わった。

---

## 4. v1.1.0 の変更点(自動購入)

### 4.1 許可の二段構え
- `MellojoyAdapter.capabilities` = すべて false(お店としての許可。従来どおり)。
- `MellojoyAdapter.automationCapabilities` = すべて true(利用者がオンにしたときだけ使う)。
- `effectiveCaps(adapter, autoPurchase)`: `autoPurchase === true` かつ `automationCapabilities` があれば後者、なければ `capabilities`。
- 結果: **設定がオフ(既定)のときは、従来と同じく通知と表示補助だけ**。クリックも移動もしない(`tests/unit/controller.test.ts` の「real-shop adapter」と `mellojoy-optin.test.ts` で確認)。

### 4.2 設定画面(`src/mobile/ui/app.ts`)
- 入力欄は、URL・「商品名」(複数行。1行に1つ、上が優先)・「種類」(任意・複数行)の3つ(v1.3.3)。表示用の「商品名」欄は v1.3.2 で廃止(`Product.name` は内部の表示用で、商品名の行などから自動で作る)。
- 「自動購入(本番のお店・自己責任)」の注意書きと、同意のチェック(「上の注意を読んで、自動購入をオンにする」)。
- メイン画面に「自動購入 ON/OFF」を表示。
- 設定ファイルの読み込み(`parseImport`)では、`autoPurchase` は **`true` と明記されているときだけ**有効(勝手にオンにならない)。

### 4.3 入力のチェック(`src/core/validation.ts`、`Service.start`)
- お店(アダプター)があるサイトでは、**商品URLは商品ページ(`/products/<名前>`)でなければならない**。ただし「商品名」(	itleKeyword)があれば、トップ・一覧ページも登録できる。
- 保存時と、`Service.start('live')` の両方で確認する(すでに保存されていたURLにも効く)。エラー文: 「商品ページのURLを入れてください。…トップページのURLと『商品名のキーワード』を入れてください」。
- キーワードは 60 文字以内(種類は 1 つ 60 文字以内)。
- 入力エラーなどで画面が作り直されても、**打った内容を残す**(`settingsDraft` / `settingsDirty`)。textarea も「入力中は作り直さない」の対象に入れた。

### 4.4 「いま開いているページから登録」
- URL は `origin + pathname` に整える。追跡用のパラメータは捨てる。
- **`?variant=<数字>` は残す**(選んだ種類を、再読み込みしても保つため)。アドレスに無いときは、購入フォーム(`form[action*="/cart/add"]` 内の `select[name=id]` または `input[name=id]`)から、いま選ばれている種類の番号を読む。数字 1〜20 桁のときだけ採用。
- 商品ページ以外で押すと警告を出す(キーワードがあれば、「一覧から探します」と案内)。

### 4.6 ログと診断(v1.2.0)
- **診断ログ**: `Controller.logDiag` が、ページの読み取り結果が変わったときだけ、「読み取り: ページ=… / 購入フォーム=… / 追加ボタン=… / 今すぐ購入=… / 選択肢=… / 在庫の読み取り=… / 価格=… / キーワード一致=…件 / 自動購入=ON」を、1 行でログに残す(状態は `diag`。同じ内容は繰り返さない。1 ページ最大 20 件)。読み取りの文は、アダプターの `describe()` が作る。個人情報は含めない。
- **診断情報をコピー**(ログ画面): バージョン、ビルド ID、日時、端末、いまのページ、ライセンスの状態(キーは含めない)、設定、実行状態、いまのページの読み取り、直近 40 件のログを、1 つの文章にしてコピーする。コピーできない環境では、下の枠に全文を出す。
- **ログをすべてコピー**(v1.3.2): 保存してあるログ(最大 1000 件)を、古い順に全件、1 つの文章にしてコピーする(先頭に、版・ビルド ID・件数・期間。1 行に、日時 | イベント | 商品 / 状態 | エラー | 所要ms)。コピーできない環境では、下の枠に全文を出す。画面に出るログは、直近 100 件のまま。`n- **ビルド ID**: ビルドした日時(例 `20261206-1432`)。「使い方」タブ(`v1.2.0 (build …)`)、設定のライセンス欄、診断情報に出る。
---

## 5. 自動購入の動作仕様

### 5.1 全体の流れ

```
[設定] 商品URL=トップ(or 一覧 or 商品ページ)、titleKeyword、optionKeywords、autoPurchase=ON
[開始] Service.start('live') → flow を新規作成、販売開始アラームを設定
[12:00] アラーム → 通知「販売開始の時刻です」→ run.lastSaleAt = その時刻
   ├─ 一覧ページにいる … 商品名のキーワードで商品リンクを探す(5.2)
   └─ 商品ページにいる … 種類を選ぶ(5.3)→ 在庫を読む → 買いに進む(5.4)
[チェックアウト画面] 引き渡し(handoff)。ツールは止まり、通知「支払い画面です。ご自身で決済してください」
```

販売開始の時刻(`run.lastSaleAt`)になるまで、**ページの移動もクリックも一切しない**。

### 5.2 一覧ページ(`PageKind='listing'`)
- 判定(`mellojoy.ts` の `parse`): パスが `/`、`/<言語>`(例 `/ja`)、`/collections/...`、`/search`。
- 収集: `a[href*="/products/"]` から、リンクの絶対URLと、周りの文字(`aria-label` または本文 + 最も近い `li/article/.card/.grid__item/.card-wrapper` の本文)を、300 文字まで。パスで重複を除く。
- 探す(`Controller.handleListing`): 条件は、(1) `titleKeyword` あり (2) `caps.autoMonitor` (3) `lastSaleAt` あり (4) 販売開始から 120 秒以内。
  - キーワードの比較は `normText`(NFKC 正規化 + 小文字 + 空白除去)。全角・半角、大文字・小文字、空白の違いは無視。
  - 未訪問の最初の一致リンクへ移動し、訪問済みに記録する(同じ商品を二度開かない)。移動前にログ「商品ページを開く」。
  - 見つからなければ、5.6 の再読み込み。

### 5.3 商品ページでの種類の選択(`adapter.selectOption`)
- 対象: `optionKeywords` が 1 つ以上、`caps.autoMonitor`、まだカートに入れていない、このページで未実施。
- 選択肢の取得: ラジオボタン(`form[action*="/cart/add"] input[type=radio]`、`variant-selects`、`variant-radios`、`fieldset` 内)。ラベルは `label[for=id]` または囲む `label`。ラジオが無ければ、フォーム内の `select` の `option`。
- 選べる条件: `disabled` でない、クラスに `disabled`/`sold-out`/`soldout` を含まない、文字に「売り切れ/売切/在庫切れ/品切れ/完売/sold out/out of stock」を含まない。
- 優先順: `optionKeywords` の上から順に、含む言葉(正規化して比較)で、最初に見つかった「選べる」もの。
- 結果(`OptionResult`):
  | status | 意味 | 動き |
  |---|---|---|
  | `selected` | 選んだ | ログ「種類を選択」。表示の切り替えを待つ(700ms)。800ms 後に再評価 |
  | `already` | すでに選ばれている | そのまま進む |
  | `no_options` | 選択肢が無いページ | そのまま進む |
  | `none` | 選びたいものが、いま選べない | 状態を「在庫なし」にして、再読み込み(強制) |

### 5.4 買いに進む(`adapter.addToCart` と `decide()`)
1. 在庫の読み取り(`parse`): `form[action*="/cart/add"]` 内の送信ボタンが `disabled` または売り切れの文言なら `out`、そうでなければ `in`。ボタンが無ければ `unknown`(= 確認が必要、推測しない)。価格は `og:price:amount` / `product:price:amount` のメタ。
2. `decide()` が `in` を見ると、価格上限・購入上限・商品の一致を確認し、`confirm` → `addToCart`。
   - 自動で進めるとき、価格上限を設定していて価格が読めなければ、進まず待つ(`needs_check`)。
3. `addToCart`:
   - 数量の入力欄(`input[name=quantity]`)に希望数量を入れる。
   - **「今すぐ購入」のボタンがあれば、それを押す**(`.shopify-payment-button__button` などで、文言が「今すぐ購入 / Buy it now」、`disabled` でないもの)。カートを経由せず、チェックアウトへ進む。
   - 無い、または押せないときは、「カートに追加」(`button[type=submit]`、`button[name=add]`)を押す。
   - 押す**前**に `flow.cartAttempted = true` を保存する(二重実行の防止)。保存に失敗したら押さない。
4. 「カートに追加」を押したあと、ページが切り替わらないテーマのために、1.5 秒後に「カートに入った」とみなし(`pendingAdd`)、カートページへ移動する。
5. カートページ(`PageKind='cart'`): 数量は `input[name^="updates["]` / `input[name="updates[]"]` の合計、空は文言で判定、`/products/<名前>` のリンクが 2 種類以上あれば `cartHasOther`。数量が読めなければ待ち、60 秒でタイムアウト停止。別の商品が入っていれば停止(`product_mismatch`)。問題なければ `/checkout` へ移動。
6. チェックアウト(`/checkout`、`/checkouts/...`): お店のアダプターは `PageKind='payment'` として扱い、`handoff`(通知して終了)。**入力も送信もしない。**

### 5.5 止まる条件(`decide()`、どの段階でも)
ログイン画面(`auth_required`)、CAPTCHA/アクセス制限(`access_restricted`)、サーバーエラー、想定外のページ、価格が上限超過、数量が購入上限超過・カートの数量超過、カートに別の商品、在庫検知から 60 秒の超過(順番待ちは 30 分)、販売終了。順番待ち(`/throttle`、`/checkpoint`)は避けず、そのまま待つ。

### 5.5a 販売時刻後の即時開始(v1.4.2。`Service.start`、`saleTimePassedToday`)
今日(JST)が販売日で、販売開始時刻をすでに過ぎている(ちょうども含む)ときに「開始」(live)を押すと、`lastSaleAt = now` として実行を始める(押した時点を販売開始とみなす)。`nextSaleAt` は次の予定日のまま。以降は通常の販売開始直後と同じ(高速モード20秒 → 再読み込み2分)。販売日でない日・時刻前は従来どおり待機。デモは対象外。テスト用の機能で、既定の挙動変更ではなく、時刻後に押したときだけ。

### 5.5b 高速モード(v1.4.0。`src/content/fastpath.ts`、`Controller.maybeStartFast`)

目的: 販売開始から5秒以内にチェックアウトへ着く(所有者の要件)。ページを何枚も読み込む流れ(一覧の再読み込み → 商品ページ → 種類の選択 → ボタン → チェックアウト)は、実機で8〜12秒かかる見込みのため、画面を切り替えずに、裏の通信(`fetch`)だけで進める。

- 条件: 自動購入オン / アダプターが `fastPath` を持つ(Mellojoy のみ。`FAST_POLICY` = 20秒・0.3秒おき) / `lastSaleAt` から20秒以内 / `cartAttempted` が false / 現在のページが商品・一覧・不明 / この販売開始で、まだ終わっていない(`sessionStorage` の `stock-assist:fast:<runId>:<lastSaleAt>`)。
- 手順(`runFast`): ①商品URLが商品ページなら、その商品の `/products/<名前>.js` だけを読む。トップ・一覧なら、そのHTMLを読み、`adapter.parse` で商品リンクを取り、商品名(上の行が優先)に合うものを集める。②商品の `.js` から、種類を決める(`pickVariant`: 種類のキーワードの優先順、売り切れは飛ばす。キーワードが無ければ、`?variant=` の指定、無ければ最初の買えるもの)。③価格の上限を確認。④`cartAttempted` を記録してから、`POST /cart/add.js`(1回)。⑤`GET /cart.js` で、1行・その種類・希望数量であることを確認。⑥チェックアウト(確認できなかったときは、カート画面)へ移動。以降は、いつもの画面の処理(引き渡し)。
- 間隔は、前の通信が終わってから0.3秒(同時に1本だけ)。販売開始の時刻ちょうどに記録がつくよう、アプリ側で時刻ちょうどにアラームを処理し(`armPrecise`)、コントローラは、販売開始の前後に40msおきに確認する(`armSale` / `pumpSale`)。
- 止まる(避けない): 価格の上限超え(`price_exceeded`)、HTTP 429/403/430・順番待ち・確認画面への移動(`access_restricted`)、カートに想定外の商品・数量(`product_mismatch`)。
- 切り替わる: 20秒たっても買えない / 通信が続けて5回失敗 / 価格を読めない → いつもの再読み込み(5.6)へ。カート追加の通信が途中で失敗したときは、記録を戻さず、カート画面で確認する。422(売り切れ・数量の上限)のときだけ、記録を戻して続ける。
- 未確認: 本物のお店での、`.js`・`/cart/add.js`・`/cart.js` の挙動、所要時間(見込み: 販売開始からチェックアウト到着まで約3秒)、お店から制限を受けないか。
### 5.6 再読み込みの規則(`Controller.maybeScheduleReload`、`RELOAD_POLICY`)
| 項目 | 値 |
|---|---|
| 期間 | 販売開始から 120 秒(`windowMs`) |
| 間隔 | 約 2 秒(`intervalMs` = 2000ms × 0.85〜1.25 のばらつき)。**最初の 1 回は、約 0.25 秒後**(販売開始の直後を逃さない) |
| 最大回数 | 60 回(実行ごとの合計) |
| 対象ページ | 一覧ページ(一致する商品が無いとき)、商品ページ(在庫なし、または選びたい種類が選べない)。それ以外のページには行わない |
| 条件 | 自動購入がオン、まだカートに入れていない、期間内 |
| 回数の保存 | `sessionStorage`(`stock-assist:reload:<runId>:<lastSaleAt>`)。**保存できないときは再読み込みしない**(安全側) |
| 一覧へ戻る | 一覧から開いた商品ページを 3 回読み直しても買えないとき、一覧(登録した商品URL)へ戻って、別の商品を探す(その商品は訪問済みにする) |

### 5.7 アプリのパネルと、ページの切り替わり
ページが切り替わるたびにスクリプトが再起動し、`Controller` が作り直される。**フローの状態(`cartAttempted` など)と実行状態は、`Store` に保存されているので、ページをまたいで続く。** アラームはメモリ上なので、再起動時に `Service.restore()` が保存済みの `nextSaleAt` から作り直す。

---

## 6. 安全仕様(まとめ)

| ID | 仕様 | 状態 |
|---|---|---|
| S-01 | 決済の確定・個人情報の入力は、常に利用者。ツールは行わない | 【実装済み】 |
| S-02 | CAPTCHA・順番待ち・購入制限・アクセス制限を避けない(止まる、または待つ) | 【実装済み】 |
| S-03 | 自動購入は、既定オフ。オンにしない限り、通知と表示補助だけ | 【実装済み】 |
| S-04 | 不明な状態では、止まる、または確認を求める(`needs_check`、`unexpected_page`) | 【実装済み】 |
| S-05 | カート追加(または今すぐ購入)の二重実行をしない(押す前に保存) | 【実装済み】 |
| S-06 | 再読み込みは、期間・間隔・回数で絞り、記録できないときはしない | 【実装済み】 |
| S-07 | ログに個人情報・認証情報を残さない(`sanitize()`) | 【実装済み】 |
| S-08 | 対象外ドメインでは動かない(`@match` と `__ALLOWED_HOSTS__`) | 【実装済み】 |
| S-09 | 販売用ファイルに、テスト用の口(`__stockAssist`、`__SA_LICENSE__`)を含めない | 【実装済み】(`security:scan` 24 項目) |
| S-10 | 通常動作中の外部通信は、認証サーバーだけ | 【実装済み】 |

不変条件(テストで確認): `autoMonitor` が false なら、`addToCart`/`gotoCart`/`gotoCheckout` を返さない。`cartAttempted` が true なら、二重にカートへ入れない。チェックアウトへは、カートの中身を確認してから進む(「今すぐ購入」はカートを経由しない)。

---

## 7. データの保存

`Store`(`src/storage/store.ts`)のキー: `settings`、`product`、`demoProduct`、`run`、`flow`、`logs`(最大 1000)、`notified`(最大 50)、`metrics`(最大 300)。モバイルでは接頭辞 `stock-assist:` を付けて JSON で保存。保存先の優先順位は `GM.getValue/setValue` → `GM_getValue/GM_setValue` → `localStorage` → メモリ。`resetAll` は設定・商品・実行状態を消し、ログとメトリクスは残す。

ページをまたぐ一時的な値(`sessionStorage`): 再読み込みの回数、同じ商品ページの読み直し回数、訪問済みの商品パス(いずれも `runId` と `lastSaleAt` を含むキー)。

ライセンスの署名鍵は IndexedDB(`assist-license`)。非抽出の ECDSA P-256。

---

## 8. ライセンス・認証サーバー(概要)

詳細は `docs/LICENSE_ARCHITECTURE.md`、`API_SPECIFICATION.md`、`DATABASE_SCHEMA.md`、`ADMIN_GUIDE.md`。

- 1 ライセンス = 1 端末環境。同時に 2 台から認証しても、片方だけが成功(D1 の部分ユニークインデックス)。
- キーは HMAC-SHA256 + ペッパーのハッシュと末尾 4 文字だけを保存。平文は保存しない。
- トークンは ES256(有効 24 時間、6 時間たてば更新)。製品 ID(`pid`)をクライアントが確認する(製品間の分離)。通信できなくても最大 24 時間は使える。
- 機種変更は無料。自主解除は 30 日に 1 回。端末を使えない場合は申請(キー・理由・連絡先)。
- 管理画面・管理 API は Cloudflare Access(メール OTP)で保護。Worker も Access の JWT を検証(二重の防御)。管理者の変更操作は同一オリジンのみ(CSRF)。
- 認証ログは 180 日で自動削除(毎日 03:17 JST の Cron)。
- 発行: 管理画面、または `npm run license:issue -- --product stock-assist-mobile --ref <参照> --note "<メモ>"`(本番 D1 に直接書く。キーは画面に 1 回だけ表示)。
- 製品は `products` テーブルの行で定義(`stock-assist-mobile` 有効、`ticket-assist-mobile` 無効)。
- 本番: Workers と D1 の無料プラン。Zero Trust Free($0、支払い方法の登録が必要)。

---

## 9. ビルドと配布

### 9.1 ビルド(`scripts/build-mobile.mjs`)
| 成果物 | コマンド | ライセンス | 難読化 | `__DEV__` |
|---|---|---|---|---|
| 販売用 `StockAssist-Mobile.user.js` | `release`(`LICENSE_API_URL`、`LICENSE_PUBLIC_JWK_FILE` が必要) | あり | あり | false |
| 確認用 `….devlic.user.js` | `release --devlic` | あり(接続先を差し替え可) | なし | true |
| 開発用 `….dev.user.js` | `release --dev` | なし | なし | true |
| 実機検証版 | `release --verify` | なし | なし | 期限 14 日 |

本番の値: `LICENSE_API_URL=https://assist-license.assist-tools-jp.workers.dev`、公開鍵は `license-secrets/prod/signing-public.jwk.json`。秘密鍵(`d`)を含むとビルドは失敗する。

### 9.2 販売用 ZIP の作り方(この順)
1. `npm run build:mobile`(検証用 5 種)と `release --verify`
2. 単体テスト `vitest run`、画面テスト `playwright test -c playwright.mobile.config.ts`
3. 本番の環境変数を設定して、`release` と `release --devlic`
4. `scripts/security-scan.mjs`(24 項目)
5. `scripts/make-pdf.mjs`(購入者向け PDF)
6. `scripts/package-mobile.mjs`(`release/StockAssist-Mobile-v<版>.zip`、9 ファイル)

注意: `make-release.mjs` は `release-src/demo-video-script.md` の【要記入】で止まるため、上の手順を個別に実行している。Windows で `node` のパスに空白があると、`make-release.mjs` が失敗するため、`C:\nodejs_ns`(`C:\Program Files\nodejs` へのジャンクション)を使っている。

### 9.3 配布
- 購入者: note の記事(有料 2,980 円、返金申請なし)に添付した ZIP。購入後、メールでライセンスの発行を申請 → 所有者が note の販売記録で確認 → 発行して返信(手動、1〜2 日以内と記載)。
- 所有者の実機検証用: Claude の Artifact のダウンロードページ(あなた専用、非公開)。保存できる拡張子の制限があるため、`.user.js` ではなく ZIP で保存する。
- **版番号とビルド ID の規則**は [VERSIONING.md](VERSIONING.md)。v1.1.0 は、同じ番号のまま中身が複数回変わったため、特定できない。**v1.2.0 から、ビルド ID で区別する。**

---

## 10. テストの状況(2026-12-06)

| 種別 | 件数 | 結果 | 内容 |
|---|---|---|---|
| 単体(Vitest) | 218 | 合格 | `flow`、`core`、`service`、`controller`、ライセンス、`mellojoy-optin`(自動購入)、`mellojoy-listing`(一覧と種類の選択)、`product-page-url` ほか |
| 画面(Playwright、iPhone サイズ) | 63 | 合格(実行中。結果は、VERIFICATION_MATRIX.md) | アプリ操作、デモ 9 場面、ライセンス 13 件、実機検証版、設定の保存(キーワード、自動購入) |
| 静的セキュリティスキャン | 24 項目 | 合格 | `npm run security:scan` |

これらは、**開発者が作った Shopify 風の模擬ページ**での確認。**本物のお店での確認ではない**。

---

## 11. 未確認・未実装・既知の制限

### 11.1 本物のお店では未確認(最重要)
自動購入の全部が未確認。特に次は、お店のページの作りと合っているかが分からない。
- 一覧ページの商品リンクの集め方と、商品名の一致
- 種類(選択肢)の選び方(ラジオボタン / `select`、売り切れの見分け方)
- 「今すぐ購入」のボタンの見つけ方(Shopify の動的ボタンは、ページの読み込み後に描画されるため、押す瞬間にまだ無いことがある。その場合は「カートに追加」にフォールバック)
- 商品ページの `?variant=` による選択の保持
- カートの中身の読み取り
- チェックアウトへの移動と、`/checkouts/...` での引き渡し

実機の確認結果(2026-12-04): トップページを商品URLにして試した版では、「確認が必要です」で止まった(商品ページではないため)。その後、設計を現在の形に作り直した。**作り直した版を、実機で通して確認した結果は、まだない。**

### 11.2 仕様上の制限
- iPhone の Safari は、画面ロック・別アプリ・別タブの間、ページの動きを止めることがある。自動購入も、画面を点けて Safari を前に出している間だけ動く。
- 販売開始のアラームはページのメモリ上。ページが閉じている間は動かない(開き直すと、保存済みの時刻から復元し、過ぎていれば警告)。
- 同時に複数のお店・複数の商品は扱えない(商品は 1 つ)。
- モバイルに、ログの書き出し、設定の書き出し、曜日の編集はない。
- 通知音は、消音スイッチや集中モードで鳴らないことがある(画面内の通知は出る)。
- 販売開始の瞬間に、お店側で在庫が足りず買えないことがある(ツールでは防げない)。

### 11.3 未実装
Android 対応、自動更新(ファイル差し替えのみ)、PC 拡張へのライセンス認証と自動購入の設定、第三者ライセンスの一覧、法務の専門家による確認(利用許諾・プライバシーポリシーはドラフト)。

### 11.4 運用上の未了
- note の記事の ZIP は、**自動購入の初版**(商品ページ必須の版より前)のまま。最新版(`release/StockAssist-Mobile-v1.1.0.zip`)に差し替えていない。記事の説明も、一覧から探す機能と、種類の選択に合わせて、書き直す必要がある。
- 同梱文書(操作マニュアル、FAQ、はじめに、更新履歴)は、一覧から探す機能まで反映済みだが、ZIP の中の PDF の画像は PC で撮った古い画面のまま。
- 公開済みの記事に、お問い合わせ先のメールアドレスが載っている(所有者が確認済みかは未確認)。
- note の「AI 学習対価還元プログラム」は、初期設定のオン(所有者の判断待ち)。
- 特定商取引法に基づく表記のページの中身は、未確認。
- 本番の鍵(`license-secrets/prod/`)のバックアップは、所有者の作業(オフラインとパスワードマネージャーの 2 か所)。

### 11.5 既知の設計上の癖
- 通知キーに `n:` が付く種別は、画面側で種別を取り出すときに `'n'` になる(表示への影響は未確認)。
- `decide()` に、自動カートがオンで自動チェックアウトがオフの組み合わせでの通知文の食い違いがある(現行のアダプターには、この組み合わせがない)。
- 設定画面の入力は、打ちかけの内容を、画面の作り直しのたびに覚えて戻す(v1.1.0 で追加)。「設定を初期化」と保存成功で破棄する。

---

## 12. 変更履歴(設計の観点)

| 日付 | 変更 |
|---|---|
| 2026-12-02 | 初版(モバイル版の実装、ライセンス、デモ)。本番のお店の自動機能は、すべて無効 |
| 2026-12-03 | 本番の認証サーバーを稼働。v1.1.0: 自動購入(オプション、既定オフ)を追加。入力チェック(商品ページのURLのみ) |
| 2026-12-05 | 「今すぐ購入」への対応。選んだ種類の `?variant=` を保持 |
| 2026-12-06 | v1.2.0。スコープを、検証・実機の不具合修正・ログ・バージョン管理に限定(所有者の指示)。ログの充実(診断ログ、診断情報のコピー)、ビルド ID、バージョン管理の規則。商品URLが販売開始まで出ない場合に対応: トップページ + 商品名のキーワードで一覧から探して開く。種類のキーワードで、売り切れでない種類を優先順に選ぶ。入力内容の保持 |
