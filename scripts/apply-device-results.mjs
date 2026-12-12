// 実機で確認できたことを、販売文書の【要記入(実機確認の結果を反映)】に反映する。
//   node scripts/apply-device-results.mjs
// 書く内容は docs/REAL_DEVICE_RESULTS.md の「確認できたこと」だけ(確認していないことは、確認していないと書く)。
// 実機が増える・結果が変わるときは、この文面を直してから、もう一度【要記入】を戻して実行する。
import { readFileSync, writeFileSync } from 'node:fs';

const DEV = 'iPhone 16 Pro(iOS 27.2.1)';
const PH = '【要記入(実機確認の結果を反映)】';
const T = {
  install: `${DEV}で、iPhone だけで導入できることを確認しました。ほかの機種・iOS では未確認です。`,
  panel: `${DEV}の Safari で、パネルの表示とライセンス認証(本番の認証サーバーとの通信を含む)を確認しました。通知音、画面ロック中や別アプリに切り替えたときの動作、実際のお店の商品ページでの在庫表示の読み取りは、確認できていません。`,
  steps: `${DEV}の画面で確認しました。ほかの機種・iOS では、表記が違うことがあります。`,
  auth: `キーの入力から「認証しました。」までは、${DEV}で確認しました。登録解除と、通信できない場合の猶予は、実機では未確認です。`,
  replace: '実機では未確認です(設定は引き継がれる設計です)。',
  howto: `${DEV}で、この流れで導入・認証できることを確認しました(2026-12-03)。`,
};
// ファイルごとに、出てくる順に置き換える
const PLAN = {
  'release-src/FAQ.txt': [T.install],
  'release-src/note_article.md': [T.install, T.panel, T.steps],
  'release-src/はじめに.txt': [T.panel],
  'release-src/インストール手順.html': [T.howto],
  'release-src/ライセンス認証マニュアル.html': [T.auth],
  'release-src/操作マニュアル.html': [T.panel],
  'release-src/更新履歴.txt': [T.replace],
};
let total = 0;
for (const [path, texts] of Object.entries(PLAN)) {
  let s = readFileSync(path, 'utf8');
  for (const t of texts) {
    const i = s.indexOf(PH);
    if (i < 0) break;
    s = s.slice(0, i) + t + s.slice(i + PH.length);
    total++;
  }
  // 文面の整合
  s = s.replace('この手順は、iPhone 実機での確認結果を反映して仕上げる予定です。', 'ほかの機種・iOS では、未確認です。');
  // 販売者向けのメモ(購入者に見せない)を消す
  s = s.replace(/\r?\n[^\n]*【要記入】の箇所は、販売者が記入してください。[^\n]*/g, '');
  s = s.replace(/\r?\n?\s*【要記入: 事実との一致を確認】/g, '');
  writeFileSync(path, s);
}
// プライバシーポリシー・利用許諾の、販売者向けメモだけを消す
for (const path of ['release-src/プライバシーポリシー.txt', 'release-src/利用許諾.txt']) {
  let s = readFileSync(path, 'utf8');
  s = s.replace(/\r?\n[^\n]*【要記入】の箇所は、販売者が記入してください。[^\n]*/g, '');
  s = s.replace(/\r?\n?[ \t]*【要記入: 事実との一致を確認】/g, '');
  writeFileSync(path, s);
}
console.log(`${total} 件を置き換えました`);
