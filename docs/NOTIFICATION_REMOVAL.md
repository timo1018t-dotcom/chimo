# Mobile 版: 通知機能の廃止(旧→新 対応表)

対象: Stock Assist Mobile(`src/mobile/`)。Chrome 拡張(`src/sidepanel` `src/background` の通知)は変更なし。

| 旧(v1.6.3) | 新 |
|---|---|
| 設定「何分前に知らせるか」`leadMinutes` | 廃止(欄・保存・事前通知アラームなし) |
| 設定「通知」セクション(通知音/事前通知/在庫通知) | 廃止 |
| 「通知音をテスト」ボタン | 廃止 |
| 通知音・振動(`Feedback.beep/vibrate/unlock`) | 廃止 |
| 端末通知(`Notification` の権限要求・表示) | 廃止 |
| 「販売開始の時刻です」等の画面内ポップアップ(sale/lead/stock/manual) | 出さない |
| 診断の「通知音・端末通知・振動」 | 削除。「画面スリープ防止」のみ残す |
| 復帰時の「通知が遅れている可能性」 | 「画面の表示が遅れている可能性」に変更 |
| 保存済み `notifyLead` `notifyStock` `soundEnabled` `leadMinutes` | 読んでも無視。設定を保存し直すと消える(再保存しない) |

維持するもの: 販売タイマー(販売開始時刻のアラーム)、画面内の状態・エラー表示(順番待ち・チェックアウト到達・支払い画面・停止)、停止処理、ログ、バージョン・更新履歴、画面スリープ防止。

実装: `Env.noAlerts`(`src/background/service.ts`)。モバイルの `createRuntime` だけが true にする。Chrome 拡張の動作は従来どおり。
`src/mobile/poc/pocFeedback.ts` は PoC(配布しない検証ビルド)専用に旧実装を残したもの。

未実施(この PR の対象外): 商品行の共通化、販売前診断、失敗原因分析、本命・予備、A/B 項目、版の引き上げ。
