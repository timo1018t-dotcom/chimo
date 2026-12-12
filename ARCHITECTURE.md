# アーキテクチャ

> **v1.1.0(2026-12-03〜)で、本番のお店の自動購入を、設定でオンにする機能として追加しました。** このファイルの「本番のお店では自動機能がすべて false」という記述は、設定がオフ(既定)のときの動きです。最新の設計は [docs/DESIGN_SPEC.md](docs/DESIGN_SPEC.md) を参照してください。

最終更新: 2026-12-02 / 読者: 保守・拡張を行う開発者。要件は [REQUIREMENTS.md](REQUIREMENTS.md)、運用は [MAINTENANCE_GUIDE.md](MAINTENANCE_GUIDE.md) を参照。

## 1. 設計の骨子

1. **判断(`decide()`)は純粋関数**。DOM にも `chrome.*` にも依存せず、「ページの読み取り結果 + 状態 + サイトの許可範囲」から「次にやること」を返すだけ。安全に関する規則はここに集約する。
2. **サイト固有の処理はアダプターに閉じ込める**。アダプターは「許可された機能(`capabilities`)」を宣言し、許可のない機能は実行経路に乗らない。
3. **`Service` / `Store` / `Controller` を Chrome 拡張とユーザースクリプトで共用**する。`chrome.*` に依存する部分だけを `Env`(と `StorageArea`、`Bridge`)として注入し、配布形態ごとに差し替える。
4. **不明な状態では安全側に停止**する。決済の確定はしない。

## 2. モジュール依存

```mermaid
flowchart TD
  subgraph common["共通(Chrome とモバイルで共用)"]
    types["src/types"]
    core["src/core<br/>flow, status, scheduler, validation,<br/>log, errors, dedupe, metrics"]
    adapters["src/adapters<br/>mellojoy, mock"]
    store["src/storage/store.ts<br/>Store / StorageArea"]
    service["src/background/service.ts<br/>Service / Env"]
    controller["src/content/controller.ts<br/>Controller / Bridge"]
  end
  subgraph chrome["PC: Chrome 拡張"]
    bgindex["background/index.ts"]
    chromeenv["notifications/chromeEnv.ts"]
    boot["content/boot.ts"]
    side["sidepanel/main.ts"]
    mockstore["mock-store/"]
  end
  subgraph mobile["モバイル: .user.js"]
    entry["mobile/userscript/index.ts"]
    app["mobile/ui/app.ts"]
    runtime["mobile/runtime/runtime.ts<br/>migrate.ts"]
    kv["mobile/storage/kv.ts, kvArea.ts"]
    feedback["mobile/notifications/feedback.ts"]
    demo["mobile/demo/mockStore.ts, session.ts"]
  end
  subgraph lic["ライセンス"]
    lclient["license/client"]
    lserver["license/server<br/>Workers + D1"]
    lshared["license/shared"]
  end
  service --> core
  service --> adapters
  service --> store
  controller --> core
  controller --> adapters
  store --> core
  core --> types
  adapters --> types
  bgindex --> service
  bgindex --> chromeenv
  boot --> controller
  side --> core
  mockstore --> boot
  entry --> app
  entry --> lclient
  app --> runtime
  app --> controller
  app --> demo
  runtime --> service
  runtime --> kv
  runtime --> feedback
  demo --> controller
  demo --> adapters
  lclient --> lshared
  lclient --> kv
  lserver --> lshared
  lclient -. "HTTPS" .-> lserver
```

注意: `Service` は `src/background/` にありますが、**モバイルも同じクラスを使います**(名前は Chrome の Service Worker に由来)。

## 3. データフロー

```mermaid
sequenceDiagram
  participant P as ページ(DOM)
  participant C as Controller
  participant D as decide()
  participant B as Bridge
  participant S as Service
  participant St as Store
  participant E as Env
  C->>P: adapter.parse(doc, url)(読み取りのみ)
  C->>B: ctx() 実行状態・商品・フロー
  B->>S: handle({t:'ctx'})
  S->>St: 読み出し
  C->>D: snapshot, flow, product, caps, now
  D-->>C: FlowAction
  alt addToCart
    C->>B: flow({cartAttempted:true})(クリックの前に保存)
    B->>S: patchFlow
    S->>St: setFlow
    C->>P: adapter.addToCart(...)
  else notifyManual / handoff
    C->>B: notify(key, ...)
    B->>S: notify(同一キーは10分間重複させない)
    S->>E: env.notify / env.playSound
  else stop
    C->>B: halt(code, reason)
    B->>S: stop → アラーム解除・ログ・通知
  end
```

`Bridge` の実装は配布形態で異なります。Chrome は `chrome.runtime.sendMessage`(コンテンツスクリプト → Service Worker)、モバイルは同一ページ内で `service.handle()` を直接呼びます(`runtime.ts`)。

## 4. `decide()`: 安全の中核(`src/core/flow.ts`)

入力は `DecideInput`(`snapshot`、`flow`、`product`、`caps`、`productKey`、`now`、`flowTimeoutMs`(既定 60 秒)、`queueTimeoutMs`(既定 30 分))。出力は `FlowAction`(`wait`/`confirm`/`addToCart`/`gotoCart`/`gotoCheckout`/`notifyManual`/`handoff`/`stop`)。

判定の優先順位(上が優先):

1. フローが `stopped`/`done` → 待つ。商品が無効 → 待つ。
2. `login`・`blocked`(CAPTCHA 等)・`error` 画面 → **どの段階でも停止**。
3. タイムアウト(在庫検知後 60 秒。順番待ちは `T4` から 30 分)→ 停止。
4. ページ種別ごと: 商品ページ(別商品・販売終了・在庫なし・読み取り不能・価格超過・購入上限超過を順に判定)/カート(別商品混入・数量超過で停止)/チェックアウト(合計が上限×数量を超えたら停止。**入力・送信はしない**)/順番待ち(回避せず待つ)/支払い(`handoff`)。
5. 知らないページ: 待機中なら何もしない。購入処理の途中なら停止。

不変条件(`tests/unit/flow.test.ts` が検証):

- `capabilities.autoMonitor` が false なら、`addToCart`/`gotoCart`/`gotoCheckout` を**決して返さない**(`notifyManual` のみ)。
- `cartAttempted` が true なら二重にカート追加しない。
- チェックアウトへ直行せず、**必ずカートページで中身(商品・数量)を確認**してから進む。
- 自動で進める場合は価格が読めないと待機(`needs_check`)。通知だけの場合は価格が読めなくても通知する。

補足: `FlowStep` の `detected` と `handoff` は型に定義されていますが、現在の `Controller` はこれらを書き込みません(`watching → confirmed`、`→ done` と進みます)。

### 購入フローの状態機械

```mermaid
stateDiagram-v2
  [*] --> watching: start(newFlow)
  watching --> confirmed: confirm(在庫検知 T1/T2)
  confirmed --> confirmed: addToCart(cartAttempted=true)
  confirmed --> carted: カート反映を観測(T3)
  carted --> checkout: gotoCart → gotoCheckout / チェックアウト到達(T4)
  confirmed --> checkout: チェックアウト到達(T4)
  checkout --> queued: 順番待ちを観測
  confirmed --> queued: 順番待ちを観測
  carted --> queued: 順番待ちを観測
  checkout --> done: 支払い画面 → handoff(通知T5)
  queued --> done: 支払い画面 → handoff
  watching --> stopped: halt(エラー・手動停止)
  confirmed --> stopped: halt
  carted --> stopped: halt
  checkout --> stopped: halt
  queued --> stopped: halt
  done --> [*]: ユーザーが決済
  stopped --> [*]
```

実店舗(自動化なし)では、step は `watching` のままです。在庫ありの表示を検知すると `notifyManual`(通知キー `manual:<runId>`)を出し、同じキーは 10 分間は再通知しません。以降もユーザーが停止するまで待機します。

## 5. アダプターと capability フラグ

```ts
interface Capabilities { autoMonitor: boolean; autoCart: boolean; autoCheckout: boolean }
interface SiteAdapter { id; label; capabilities; matches(url); productKey(url);
                        parse(doc, url): PageSnapshot; addToCart(doc, qty); cartUrl(url); checkoutUrl(url) }
```

| アダプター | 対象 | capabilities | 備考 |
|---|---|---|---|
| `MellojoyAdapter` | `https://www.mellojoyjapan.com`(ホスト名完全一致) | **すべて false**(`OPERATOR_PERMISSION`) | `addToCart` は常に false、`cartUrl`/`checkoutUrl` は null。セレクタは未検証 |
| `MockStoreAdapter` | `https://demo.stock-assist.invalid/mock-store/…`(アプリ内)、`chrome-extension://…/mock-store/…`(PC) | すべて true | `data-sa-*` 属性を読む。構造変更モードで `data-x-*` に変わり `unknown` を返す |

- `parse()` は**読み取り専用で、ネットワークアクセスをしない**契約です。ページを自動で再読み込みしない設計のため、実店舗では「ユーザーが開いているページで表示が変わったとき」にしか検知できません。
- `ADAPTERS` の配列順に `matches()` を試します(`findAdapter`)。
- ページ上の DOM を読む行為そのものが規約上どう評価されるかは、本書の範囲外です。**法務の確認事項**として扱ってください(RELEASE_CHECKLIST の法務項目)。

## 6. Env 注入による再利用

| 注入点 | Chrome 拡張 | ユーザースクリプト(`createRuntime`) |
|---|---|---|
| `StorageArea`(`Store` の保存先) | `chrome.storage.local` | `kvArea(kv)`(GM → localStorage → メモリ) |
| `Env.notify` | `chrome.notifications` | 画面内の通知バナー + `Feedback.notify`(端末通知が使えれば補助) |
| `Env.playSound` | offscreen ドキュメントで WebAudio | `Feedback.beep()` + `vibrate()`。鳴らせなければ警告 |
| `Env.setAlarm` など | `chrome.alarms`(スリープ中も保持、復帰時に発火) | **メモリ上の `Map`**。ページの 250ms タイマー(`tick()`)が時刻を確認 |
| `Env.openTab` | `chrome.tabs.create` | 同じタブで移動(`location.assign`)。デモなら模擬ストアを開く |
| `Bridge` | `chrome.runtime.sendMessage` | `service.handle()` の直接呼び出し |
| `extensionOrigin` | 拡張の origin | `https://demo.stock-assist.invalid` |

モバイルのアラームはメモリ上にあるため、**ページが再読み込みされると消えます**。起動時に `service.restore()` が呼ばれ、保存済みの `run.nextSaleAt` から再作成します。休止中に開始時刻を過ぎていた場合はログを残し、60 秒を超えて遅れていれば通知して次回へ送ります。

## 7. ストレージ設計

`Store`(`src/storage/store.ts`)のキー: `settings`、`product`、`demoProduct`、`run`、`flow`、`logs`(最大 1000)、`notified`(最大 50)、`metrics`(最大 300)。状態は変数に持たず、必ず保存する(Chrome の Service Worker は止まるため)。`resetAll` は設定・商品・実行状態を消し、**ログとメトリクスは残す**。

モバイルでは各キーに接頭辞 `stock-assist:` が付き、JSON 文字列で保存されます。他に `schema`、`ui-prefs`、`license`、`install-key-jwk`(代替方式のみ)、`poc-state`(旧 PoC、移行元)があります。ライセンスの鍵は IndexedDB(DB `assist-license`)に保存します。

- **Kv の優先順位**: `GM.getValue/setValue`(非同期)→ `GM_getValue/GM_setValue` → `localStorage` → メモリ。`@grant` は両形式を宣言。診断画面に保存方式(`kv.kind`)を表示。
- **`kvArea` のキャッシュ**: 読み込みはページの生存中キャッシュ(読み取りスルー)。書き込みは `Kv` への保存が完了してからキャッシュを更新(書き込みスルー、永続化に失敗したまま進まない)。**画面が再び見えたとき(`visibilitychange`/`pageshow`)に `invalidate()` してキャッシュを捨てる**(他のタブでの書き換えに備える)。
- 設計上の注意: キー単位で丸ごと書き換える(例: `logs` の配列)ため、複数タブが同時に動くと後勝ちで一部が失われ得ます。無効化は「画面が見えたとき」だけです。
- **スキーマ移行**: `runtime/migrate.ts` の `CURRENT_SCHEMA`(現在 1)。起動のたびに `migrate()` を呼ぶ。0→1 は PoC の販売開始時刻を設定へ引き継ぐ。
- 実機の GM ストレージの永続性・容量・iCloud 同期の影響は【未確認】(`docs/POC_DEVICE_CHECKLIST.md` で確認する項目)。

## 8. アプリ内模擬ストアが iframe + 仮想ホストである理由

- Userscripts の `@match` は http/https のみ(file:// 不可)。かつ「サーバー不要・PC 不要」の要件があるため、模擬ストアは**スクリプトに内蔵**し、パネル内の `iframe` に描画します(`doc.write` で同一オリジンの文書として書く)。
- 仮想ホスト `demo.stock-assist.invalid` は予約済み TLD `.invalid` で、実在せず名前解決もされません。`MockStoreAdapter.matches()` が https + このホスト + `/mock-store/` で判定でき、`validateUrl` も https として通せます。`MockStoreEngine.go()` はこのホスト以外へ移動しません。
- `Service.start('demo')` は `findAdapter(url).id === 'mock-store'` を必須にしており、**デモが実店舗を対象にできません**。
- ページ全体を遷移させるとスクリプトの UI・タイマーが作り直されるため、iframe 内の仮想遷移にしています。ページが切り替わるたびに新しい `Controller` を付け直します(`onPage`)。
- 再描画のたびにデモのオーバーレイを作り直すと iframe が消えて在庫復活のタイマーが止まるため、`demoOverlay` は要素を使い回します。
- メインページの `Controller` は `adapter.id !== 'mock-store'` のときだけ起動します(実店舗ページの受動的な読み取り用)。

## 9. ビルドパイプライン

| 成果物 | コマンド | ライセンス | 難読化 | minify | 対象ホスト | `__DEV__`(テスト用フック) |
|---|---|---|---|---|---|---|
| 販売用 `StockAssist-Mobile.user.js` | `release`(`npm run build:release`) | あり | **あり** | あり | `www.mellojoyjapan.com` のみ | false |
| `….dev.user.js` | `release --dev` | なし | なし | なし | + localhost、127.0.0.1 | true |
| `….devlic.user.js` | `release --devlic` | あり(接続先・公開鍵は実行時に差し込み) | なし(`--obfuscate` で `.obf`) | なし | + localhost、127.0.0.1 | true |
| PoC / 実機検証 | `poc`、`licensecheck`(`StockAssist-LicenseCheck.user.js`) | — | なし | あり(`--dev` なし) | 本番ホストのみ(`--dev` で localhost を追加) | — |

`licensecheck`(`src/mobile/licensecheck/index.ts`)は、iPhone 実機で GM ストレージ・Web Crypto(非抽出鍵)・IndexedDB の鍵保管・認証サーバーへの通信が使えるかを画面に表示する**検証専用**のスクリプトで、販売物ではありません。本番ホスト限定のビルドは `node scripts/build-mobile.mjs licensecheck`、localhost も対象にする検証ビルドは `licensecheck --dev`(`npm run build:mobile` に含まれる)。実機での実行結果はまだありません【未確認】。

- Vite の IIFE ライブラリ(`target: safari15`)で単一ファイルにし、ヘッダー(`@match`、`@run-at document-end`、`@noframes`、`@grant`)を付与します。販売ビルドは `@grant GM.xmlHttpRequest` と `@connect <認証サーバーのホスト>` が加わります。
- 販売ビルドの必須環境変数: `LICENSE_API_URL`(https のみ)、`LICENSE_PUBLIC_JWK_FILE`(公開鍵。秘密鍵 `d` を含むと**ビルドが失敗**)。任意: `SUPPORT_CONTACT`、`PRODUCT_ID`(既定 `stock-assist-mobile`)、`DIST_ID`(再配布追跡用の目印。個人情報を入れない)。
- 難読化(`javascript-obfuscator`)は文字列配列(base64)・識別子の 16 進化などの軽い設定で、制御フロー平坦化・自己防衛・デバッグ防止は**使いません**(速度と互換性を優先)。解析のコストを上げる補助策で、**コピー防止の完全な手段ではありません**。
- **`__stockAssist`(開発用のテストフック)と `__SA_LICENSE__`(認証先の差し替え)は `__DEV__` が true のビルドにだけ含まれ、販売ビルドには含まれません**。リリース前に成果物を文字列検索して確認します(MAINTENANCE_GUIDE 7章)。
- 販売用 ZIP は `npm run package:mobile`(`scripts/package-mobile.mjs`)が作ります。同じ入力から同じ ZIP ができ(更新日時とファイル順を固定)、開発用の `@match`(localhost)・`@connect` の欠落・テスト用の口・秘密鍵らしき値が見つかると中止します(`--review-only` は体裁確認用で販売不可)。購入者向けの PDF は `npm run pdf`(`scripts/make-pdf.mjs`)、販売用ビルドの静的チェックは `npm run security:scan`(`scripts/security-scan.mjs`)です。
- PC 拡張は `scripts/build.mjs` が Vite で `dist/` に出力(ES module の background + IIFE の content script、`manifest.template.json` から manifest 生成)。

## 10. ライセンス構成(概要のみ)

クライアント(`src/license/client`)は、非抽出の ECDSA 鍵を IndexedDB に保存し(不可なら GM ストレージに JWK、さらにメモリ)、サーバーのチャレンジに署名して継続認証します。トークンは ES256(公開鍵は販売ファイルに埋め込み)。サーバーは Cloudflare Workers + D1 で、管理画面は Cloudflare Access で保護します(Access の JWT をサーバー側でも検証し、管理者の変更操作(POST)は同一オリジンのページからのものだけ受け付けます)。クライアントは、サーバーが `license_disabled`(停止・無効)と返しても登録情報を残し、10 分おきに更新を試みて、再開されれば自動で復帰します。詳細は [docs/LICENSE_ARCHITECTURE.md](docs/LICENSE_ARCHITECTURE.md)、API は [docs/API_SPECIFICATION.md](docs/API_SPECIFICATION.md)、DB は [docs/DATABASE_SCHEMA.md](docs/DATABASE_SCHEMA.md)。IndexedDB は対象サイトのオリジンに属するため、同サイトのスクリプトから理論上アクセスできる点に注意(`keystore.ts` のコメント)。

## 11. 新しいサイトのアダプターを追加する手順

1. **規約を確認**し、結果を `docs/RESEARCH.md` に記録する(確認 URL・日付・禁止/許諾の記載)。許諾が確認できなければ `capabilities` はすべて `false` にする。
2. `src/adapters/<site>.ts` に `SiteAdapter` を実装する。
   - `id`、`label`、`capabilities`(まず全 false)。
   - `matches(url)`: `https:` かつホスト名の**完全一致**。
   - `productKey(url)`: 商品を識別するキーを URL から取る。
   - `parse(doc, url)`: 読み取りのみ。ログイン・CAPTCHA・エラー・順番待ち・商品・カート・チェックアウト・支払いを `PageKind` に分類し、在庫が読めなければ `stock: 'unknown'`(**推測で `in` にしない**)。
   - `addToCart`/`cartUrl`/`checkoutUrl`: 許諾まで `false`/`null`。
3. `src/adapters/index.ts` の `ADAPTERS` に追加する。
4. 対象ドメインを追加する: PC は `manifest.template.json` の `content_scripts.matches`、モバイルは `scripts/build-mobile.mjs` の `PROD_HOSTS`(`@match` と `__ALLOWED_HOSTS__` に反映)。
5. テストを足す: `tests/unit/controller.test.ts` の「real-shop adapter」と同じ形で、DOM の固定データ(フィクスチャ)から「通知のみ・クリックしない・読めなければ `needs_check`」を確認する。許諾を得て `capabilities` を有効にする場合は `flow.test.ts` の capability 系テストも追加する。
6. 実サイトでの動作は**所有者が自分のブラウザで確認**する(開発者がサイトを自動取得して調べない)。確認前は README と `RESEARCH.md` に「未検証」と書く。
7. `docs/RESEARCH.md`、README、`RELEASE_CHECKLIST.md` を更新する。

## 12. 既知の設計上の癖

- `Service.notify` で通知キーに `n:` が付く種別(`checkout`、`queue`、`payment`、`error`)は、`runtime.ts` が ID から `Notice.kind` を取り出す際に `'n'` になる(`open:` 付きの種別は正しく取れる)。現在の UI は `kind` を使っていないため表示への影響は確認していない。
- `decide()` のカート判定で、自動カートが有効かつ自動チェックアウトが無効の組み合わせでは `notifyManual('cart_ready')` を返すが、`Controller` の通知文は「在庫ありの表示を検知しました」固定。現行のアダプターにこの組み合わせはない。
- `Service.schedule()` の `saleAt` 変数は、直後に `fresh ?? saleAt` で上書きされる(動作には影響しない)。
