# 事前調査 (research.md)

作成日: 2026-12-02
**注意: 本書は技術的な調査メモであり法的助言ではありません。** 取得できていない項目は「未確認」と明記します。

## 1. MellojoyJapan 利用規約

| 項目 | 内容 |
|---|---|
| 確認 URL | https://www.mellojoyjapan.com/pages/terms-of-service (HTTP 200 取得成功) |
| 確認 URL | https://www.mellojoyjapan.com/ (HTTP 200、本文の一部のみ抽出) |
| 確認日 | 2026-12-02 |
| 規約の最終更新日 | 表示なし(Section 19 で随時更新・定期確認は利用者責任と記載) |
| プラットフォーム | Shopify(規約本文・フッター表記より) |

### 関連条項(要旨。原文は上記URLを参照)
- Section 2: サービスの一部の複製・販売・転売・利用、サービスへのアクセスを書面許可なく行わないことに同意。
- Section 5: 商品・サービスの数量制限の権利を留保。
- Section 6: 1人/1世帯/1注文あたりの購入数量の制限・キャンセル権を留保。同一アカウント/カード/住所の注文も対象になり得る。転売業者・卸業者と思われる注文を制限・拒否する権利を留保。
- Section 7: 運営が提供する第三者ツールの話であり、利用者が導入する拡張機能の可否を定めるものではない。
- Section 12(i): **スパイダー、クロール、スクレイピングの禁止**。
- Section 12(k): **サービスのセキュリティ機能の妨害・回避の禁止**。
- Section 12(h): 他人の個人情報の収集・追跡の禁止。
- Section 13/16: 運営はサービスを随時停止でき、違反が疑われる場合は通知なくアクセス拒否・終了が可能。

### 許可されている機能
- 規約上、自動化ツール・ボット・拡張機能を**明示的に許可する記載は確認できず**。
- ユーザー本人が通常のブラウザで手動閲覧・手動購入すること(通常利用)。

### 禁止・リスクのある事項
- 継続的な自動アクセス(ポーリング)、クロール/スクレイピング(12(i))。
- 自動カート追加・自動チェックアウト(許諾なし)。
- 順番待ち・アクセス制限・認証等の回避(12(k))。
- 購入した商品の転売(Section 2/6)。

### 公式案内(トップページ告知)
- 「毎日12時に商品在庫を更新」と告知されている。
- 短時間の同時注文で在庫超過の場合は自動キャンセル・返金され、メールで通知される。
- PayPal 決済が一時停止中(再開時期未定)。
- 入荷通知(notify-me)・待機列・商品別の購入上限の記載は取得範囲では確認できず(**未確認**)。

### 不明点
- 特定商取引法に基づく表記ページ (/pages/特定商取引法に基づく表記-1) は未取得。
- 運営者(MellojoyJapan)への許諾問い合わせは未実施。**実施・回答取得はユーザーの作業**。
- /products.json 等の取得は行っていない(規約上の検討が必要なため)。

### 本プロジェクトへの結論
1. **Mellojoy 本番では自動監視・自動カート・自動チェックアウトを無効**にする(MellojoyAdapter は「手動で開いたページ上での表示補助・通知」のみ)。
2. 自動操作は MockStoreAdapter(ローカル模擬サイト)限定で実装・検証する。
3. 運営者から**書面での許諾**が得られた場合のみ、許諾範囲の機能をアダプターのフラグで有効化できる設計にする。

## 2. Shopify 公式ドキュメント (確認日 2026-12-02)

| URL | 結果 |
|---|---|
| https://help.shopify.com/en/manual/checkout-settings/bot-protection | 取得成功 |
| https://help.shopify.com/en/manual/intro-to-shopify/bots.md | 取得成功 |
| https://help.shopify.com/en/manual/intro-to-shopify/bots/types-and-intents.md | 取得成功 |

- Shopify は「自動チェックアウトボット」を望ましくないボットと分類(Restock bot / Checkout bot)。Plus 限定の bot protection(reCAPTCHA/hCaptcha)で店舗側が対策できる。
- 「Don't allow bots to auto-complete checkouts」設定は既定で有効(店舗側で変更可)。
- 第三者の自動購入ツールを明示的に許可・禁止する文言は確認した範囲にはない。**Shopify 利用規約本体は未確認。**
- **結論**: 自動カート・自動チェックアウトはストア側がブロックし得るため、本製品は「CAPTCHA/チャレンジを回避しない」「出たら停止してユーザーに引き渡す」設計とする。

## 3. Chrome 拡張 公式ドキュメント (確認日 2026-12-02)

| 項目 | 確認内容 (出典: developer.chrome.com 各APIページ) |
|---|---|
| alarms | `alarms` 権限。1秒未満は無視。スリープ中も動くが端末は起こさない。復帰時に取りこぼしは発火(繰り返しは最大1回)。`persistAcrossSessions` は Chrome 150+。SW 起動時に `alarms.get` で存在確認・再作成が推奨。**PC/Chrome を完全に閉じている間は実行されない**(明示記述なし。仕様上の推測)。 |
| sidePanel | `sidePanel` 権限、Chrome 114+。`setPanelBehavior({openPanelOnActionClick:true})` で拡張アイコンから開く。 |
| offscreen | `offscreen` 権限、Chrome 109+。AUDIO_PLAYBACK は無音30秒で閉じられる。静的HTML必須。同時に1つ。 |
| notifications | `notifications` 権限。basic 型、`requireInteraction` で操作まで表示。 |
| Service Worker | 30秒無操作で終了。イベント/API呼び出しでリセット。グローバル変数は消える→ storage に保存。 |
| storage | `storage.local` 10MB。`storage.session` 10MB(メモリ・再起動で消える)。 |
| テスト | Chrome/Edge 安定版は拡張機能の side-load 用フラグを削除済み(Playwright公式)。Playwright 同梱 Chromium の使用が推奨(`channel: 'chromium'`)。 |

- 設計への反映: 状態は全て `chrome.storage.local` に保存し、SW 再起動時に復元。アラームは SW 起動時に再作成。「正確な発火時刻は保証しない」ことを UI/マニュアルに明記。
- 未確認: Chrome 137 の側の一次資料、alarms 最小間隔(1秒 vs 30秒)の記述の不整合。→ 設計は30秒以上の周期でも成立するようにし、カウントダウン表示は UI 側のタイマーで行う。

## 4. note (ファイル販売仕様)
- note ヘルプ (https://www.help-note.com/) は HTTP 403 のため**取得できず、未確認**。ZIP添付可否・容量上限・手数料・ツール販売の規則は**ユーザーが note 上で確認する作業**として RELEASE_CHECKLIST に記載する。推測での記載はしない。

## 5. 外部ライブラリのライセンス
- 依存確定後に `npm ls` / 各 LICENSE で一覧化し、THIRD_PARTY_NOTICES に記載する(STEP 8 で実施)。
