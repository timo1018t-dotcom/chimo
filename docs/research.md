# 技術調査 (RESEARCH.md)

作成: 2026-12-02 / 最終更新: 2026-12-02
**本書は技術メモであり法的助言ではありません。確認できなかった項目は「未確認」と明記します。**
調査は WebFetch で公式ページを読む方法で実施。MDN の互換性表(Browser compatibility)は取得できなかったため、**iOS Safari の対応可否は MDN 本文からは確認できていません**。

## A. モバイル版の技術判断(今回の調査から)

| 論点 | 確認できたこと | 設計への反映 |
|---|---|---|
| iPhone だけで導入 | Userscripts は App Store アプリ。ディレクトリ設定後、`.user.js` を指定フォルダに置く、または Safari で `.user.js` の URL を開いて popup から導入できる(README)。 | 販売ZIPをファイルアプリで展開 → Userscripts フォルダへ移動、の手順をマニュアル化。実機での手順確認は**未実施**。 |
| 最低 iOS | README は iOS 15.1 以上、App Store は iOS 15.0 以上と**表記が不一致**。リリースノートに記載なし。 | 製品の最低対応は **iOS 15.1 以上と表記**し、実機検証した版だけを「検証済み」と書く。 |
| メタデータ | `@match`(http/https のみ)、`@include/@exclude`、`@run-at`(document-start/end/idle)、`@inject-into`(auto/content/page)、`@grant`、`@noframes`、`@updateURL/@downloadURL`、`@require` を確認。**`@connect` は記載なし。** | `@match` は対象サイトに限定。外部通信しないので `@connect` 不要。`@noframes` を付ける。 |
| ストレージ | `GM.setValue/getValue/deleteValue/listValues` は**非同期**。同期の `GM_getValue` は記載なし。GM API は **content スコープ(`@grant` 指定)でのみ利用可**。`@grant none` は page スコープで GM API なし。 | **`@grant GM.getValue / GM.setValue / GM.deleteValue`** を宣言して GM 保存を主に使い、使えない環境では `localStorage` に自動フォールバック。 |
| 通知 | `GM.notification` は記載なし(**未確認=無い前提**)。Notification API は MDN 本文でセキュアコンテキスト限定・ユーザー操作での許可が必要と確認。iOS Safari の通常タブで使えるかは**未確認**。 | **画面内バナーを主、Notification API / 振動は「使えれば使う」補助**。音と画面表示にフォールバック。 |
| 音声 | WebKit 公式(2016年記事)でメディア再生はユーザー操作が必要。MDN Web Audio でも「ユーザー操作の中で AudioContext を作成/再開」。AudioContext 自体の iOS の扱いは当該記事に記載なし。現行 iOS の挙動は**未確認**。 | **「開始」ボタンのタップ内で AudioContext を作成・resume** して保持。再生できなければ画面通知のみにフォールバック。実機確認は必須。 |
| 画面スリープ | Screen Wake Lock API は MDN で Baseline 2025(最新環境で対応)。Safari/iOS の対応版は互換性表を取得できず**未確認**。非表示になると自動解除される(再取得が必要)。 | 待機中は **Wake Lock を試行(失敗しても動く)**、`visibilitychange` で再取得。非対応なら「画面を点けたままにしてください」を表示。 |
| バックグラウンド | Page Visibility: 画面オフで `hidden`。非表示タブはタイマー制限があると MDN に記載(Safari 固有の数値・画面ロック時の JS 停止は**公式未確認**)。 | カウントダウンは絶対時刻(`Date.now()`)から毎回計算(setInterval の精度に依存しない)。`visibilitychange`/`pageshow` で再計算し、**遅延を検知したら警告**。Safari を前面に開いたままが基本運用。 |
| Userscripts の既知制限 | CSP の厳しいページでは実行が拒否される場合あり。外部編集後は popup を開くまで反映されない。iCloud 同期は遅延する。ページ遷移/SPA での挙動、Safari 非アクティブ時の挙動は**記載なし(未確認)**。 | 対象サイトの CSP での動作は**実機確認が必要**。ページ遷移ごとにスクリプトが再実行される前提で、状態を保存して復元する設計にする。 |
| デモの置き場所 | `@match` は http/https のみ(file:// 不可)。サーバーなし・PC不要の要件と両立が必要。 | **模擬ストアはスクリプトに内蔵(パネル内の仮想ストア)**。外部サイトを用意しなくてもiPhoneだけでデモ可能にする。 |

参照 URL(確認日 2026-12-02):
- https://github.com/quoid/userscripts / https://raw.githubusercontent.com/quoid/userscripts/main/README.md / https://github.com/quoid/userscripts/releases / https://apps.apple.com/app/userscripts/id1463298887 / https://github.com/quoid/userscripts/tree/release/4.x.x
- https://webkit.org/blog/6784/new-video-policies-for-ios/
- https://developer.mozilla.org/en-US/docs/Web/API/Notification , /Vibration_API , /Screen_Wake_Lock_API , /Page_Visibility_API , /Web_Audio_API/Best_practices

未取得・未読(公式未確認): Userscripts の `docs/contributing.md` と公式サイト、WebKit のタイマー制限/bfcache の公式記述、iOS 16.4 の通知仕様。

## B. Android(調査中)
Userscripts アプリは iOS/macOS 向け。Android は別方式が必要。結果は下記「F. Android」を参照(核心部分は未確認)。

## C. note の規約・ファイル配布仕様(確認日 2026-12-02。アプリ内ブラウザで公式ページを読んで確認)
※ 最初の取得(自動取得)は 403 で失敗したが、通常のブラウザでは読めた。以下は要約であり、原文は各URLを参照。規約は更新されるため、**販売前にもう一度確認する**こと。

| 項目 | 確認できた内容 | 出典 |
|---|---|---|
| ファイルの販売 | 記事に価格を設定(有料記事)し、**有料エリアにファイルを添付して販売できる** | https://www.help-note.com/hc/ja/articles/360016349894 |
| ZIP | アップロードできない場合は **Zip形式に圧縮して**アップロードするよう案内されている(ZIPは使える) | 同上 |
| 容量・回数 | **1ファイル50MBまで**。1日のアップロード回数の上限: 無料会員10回 / noteプレミアム100回 / note pro 300回 | 同上 |
| ウイルスチェック | アップロードされたファイルは、noteがウイルスチェックを行っている。規約に反するファイルは運営が削除することがある | 同上 |
| ダウンロード | **下書きの状態ではダウンロードは有効にならず、公開後に有効**になる(公開前にダウンロードの動作は確認できない) | 同上 |
| 手数料(事務手数料) | 購入者の決済手段で変わる: クレジットカード 5% / 携帯キャリア 15% / PayPay 7% / Amazon Pay 7% / noteポイント 10% / PayPal 6.5% | https://www.help-note.com/hc/ja/articles/360011358873 |
| 手数料(プラットフォーム利用料) | (売上金額 − 事務手数料)の **10%**(有料記事)。さらに、売上金の振込1回あたり振込手数料 **270円** | 同上 |
| 契約の当事者 | 購入者とクリエイター(あなた)が直接契約する。noteは当事者ではなく、トラブルは当事者間で解決 | https://terms.help-note.com/hc/ja/articles/44943817565465 (noteご利用規約・クリエイター規約) |
| 特定商取引法 | クリエイターは、自身のページに特定商取引に関する法令に従った表示を行う(「特商法の表示について」のFAQを参照) | 同上 |
| 返金 | クリエイターが「返金可能」を選択した場合、購入から24時間以内に購入者が申し出て、noteが認めたときに契約解除。クリエイターが返金不可を選んだ場合は原則返金なし(設定の対象はnoteが指定する種類のコンテンツのみ) | 同上 |
| 18歳未満 | 18歳未満のクリエイターが有料で販売するには、親権者の包括的な同意が必要 | 同上 |

### クリエイター規約の禁止事項のうち、本製品・記事に関係するもの
- **コンピューター・ウィルスその他有害なプログラムを含むもの**は禁止。→ 難読化したスクリプトが、ウイルスチェックで誤検知される可能性は**未確認**(公開前にダウンロードを試せないため、公開後に確認が必要)。
- **「必ずもうかる」等、購入者に著しい誤解を招く表現**は禁止。→ 記事に「必ず買える」等は書かない。購入の成功は保証しないと明記する(現在の記事はそうなっている)。
- **確定・未確定を問わず、売上や利益を公開して購入を煽る**行為は禁止。→ 記事に販売実績を煽る表現を入れない。
- 法令・公序良俗に反するもの、他者の権利を侵害するものは禁止。→ 本製品は、対象店の規約に反する使い方(自動購入など)を勧めない・実装しない(本番で自動操作を無効にしている)。
- 運営は、規約の遵守状況を確認するため、添付ファイルを含む内容を確認できる。

### 手取りの試算(価格 2,980円・税込の例。購入者の決済手段で変わる)
| 決済手段 | 事務手数料 | プラットフォーム利用料 | 手取り(1件・振込手数料270円は別) |
|---|---|---|---|
| クレジットカード(5%) | 149円 | 283円 | 2,548円 |
| PayPay(7%) | 208円 | 277円 | 2,495円 |
| 携帯キャリア(15%) | 447円 | 253円 | 2,280円 |
※ 小数点以下は切り捨て(noteの計算例に従う)。インフラ費用(Cloudflare 無料枠の範囲)は別に考える。

### まだ確認できていないこと
- **ソフトウェア・ツールを販売してよいかどうか**を明記した条文は、読めた範囲では見つからなかった(禁止事項に直接当たる項目は無いが、「有害なプログラム」の解釈は運営の判断)。心配なら、noteのサポートに問い合わせる。
- 加盟店規約(https://note.com/terms/seller_creators)は、ポイント決済の加盟店向けのため未読。
- 「特商法の表示について」のFAQの中身、noteのガイドライン(販売できないもの)の個別ページは未読。
## D. MellojoyJapan 利用規約

| 項目 | 内容 |
|---|---|
| 確認 URL | https://www.mellojoyjapan.com/pages/terms-of-service (HTTP 200)、https://www.mellojoyjapan.com/ (HTTP 200、本文の一部のみ) |
| 確認日 | 2026-12-02 / 規約に最終更新日の表示なし(Section 19: 定期的な確認は利用者の責任) |
| 基盤 | Shopify(規約本文・フッター表記) |

- Section 2: サービスの一部の複製・販売・転売・利用、サービスへのアクセスを書面許可なく行わないことに同意。
- Section 5/6: 数量制限・1人/1世帯/1注文あたりの制限・キャンセルの権利を留保。転売業者と思われる注文を制限・拒否する権利を留保。
- Section 7: 運営提供の第三者ツールの話で、利用者が導入するツールの可否を定めるものではない。
- **Section 12(i): スパイダー・クロール・スクレイピングの禁止 / 12(k): セキュリティ機能の妨害・回避の禁止**。
- Section 13/16: サービスの停止、違反が疑われる場合の通知なしの利用終了。
- 自動化ツール・拡張機能・スクリプトを**明示的に許可する記載は確認できず**。
- トップ告知: 「毎日12時に商品在庫を更新」、同時注文で在庫超過時は自動キャンセル・返金、PayPal 一時停止中。入荷通知・待機列・商品別の購入上限は確認できず。
- 未確認: 特定商取引法に基づく表記ページ、運営者への許諾問い合わせ(**ユーザーの作業**)、`/products.json` は規約上の検討が必要なため取得していない。

**結論**: 本番(Mellojoy)では自動監視・自動カート・自動チェックアウトを無効にし、「ユーザーが自分で開いたページの表示補助・通知・カウントダウン」に限定する。自動フローは模擬ストアのみ。運営者の書面許諾が得られた場合のみ、許諾範囲の機能をアダプターのフラグで有効化できる設計とする。

## E. Shopify・Chrome 拡張(PC版)の調査
### Shopify (確認日 2026-12-02)
- https://help.shopify.com/en/manual/checkout-settings/bot-protection 、…/intro-to-shopify/bots.md 、…/bots/types-and-intents.md を取得。
- 自動チェックアウトボットは「望ましくないボット」に分類。Plus 限定の bot protection(reCAPTCHA/hCaptcha)で店舗側が対策可能。「自動チェックアウトを許可しない」設定は既定で有効。
- 第三者の自動購入ツールを明示的に許可/禁止する文言は確認範囲になし。Shopify 利用規約本体は**未確認**。
- 設計: CAPTCHA/チャレンジは回避せず、出たら停止してユーザーに引き渡す。

### Chrome 拡張 (PC版)
- alarms: 1秒未満は無視。スリープ中も動作するが端末は起こさず、復帰時に取りこぼしを発火(繰り返しは最大1回)。`persistAcrossSessions` は Chrome 150+。ブラウザ/PC を完全に閉じている間の扱いは明示なし。
- sidePanel: Chrome 114+。offscreen: Chrome 109+(AUDIO_PLAYBACK は無音30秒で閉じる)。Service Worker は30秒無操作で終了 → 状態は storage に保存。storage.local 10MB。
- Chrome 安定版は拡張の自動読み込みフラグを廃止(Playwright公式)。E2E は Playwright 同梱 Chromium を使用。
- 参照: developer.chrome.com 各 API ページ、https://playwright.dev/docs/chrome-extensions

## F. Android(調査結果の追記欄)
確認日 2026-12-02。**Android で「どのブラウザ+どのマネージャーで動くか」の核心は公式ページから確認できていません。** Android 対応は「同じ `.user.js` が動く可能性があるが実機未検証」として扱い、販売ページでは対応保証をしない(iPhone を優先・保証対象、Android は検証後に追記)。

| 項目 | 結果 |
|---|---|
| Firefox for Android に任意アドオンを入れられるか | **未確認**(support.mozilla.org は Client Challenge 画面で本文取得不可)。extensionworkshop の差分ページは Android が WebExtensions API の一部のみ提供と記載(`menus`/`sidebarAction` 等は非対応、権限は自動付与)。 |
| Violentmonkey | トップページに Android 言及なし(**Android Firefox 対応は未確認**)。GM API は `GM_getValue`/`GM_notification`/`unsafeWindow` を文書化。`GM_info.platform.os` に `'android'` の値がある。 |
| Tampermonkey | Chrome/Edge/Safari/Opera Next/Firefox 向け。「QR で iPhone または Android で使える」旨の記載あり(詳細ページ /qr は未読、**どの Android ブラウザかは未確認**)。ドキュメントは `GM_` 形式(`GM.` 形式は目次に無し)。`GM_notification` あり。 |
| Chrome for Android の拡張対応 | **未確認**(developer.chrome.com の拡張ページに Android 言及なし)。 |
| Android での Notification API | **未確認**(MDN の互換性表が読み込めず)。 |

設計への反映:
- ストレージは **`GM.getValue/setValue` → `GM_getValue/GM_setValue` → `localStorage`** の順に自動選択する。`@grant` には両形式を宣言。
- 通知は GM_notification が使えれば補助的に使い、基本は画面内バナー+音(iOS と同じ方針)。
- 未読リンク(次の調査候補): https://extensionworkshop.com/documentation/publish/install-self-distributed/ 、https://www.tampermonkey.net/qr

## G. 外部ライブラリのライセンス
- ビルド時のみ使用(販売物に同梱しない): vite, typescript, vitest, jsdom, @playwright/test, @types/*。
- 販売物(.user.js / 拡張 ZIP)に取り込まれるランタイム依存は**なし**(自前コードのみ)。STEP 10 で `npm ls` と各 LICENSE を確認して一覧化する。
