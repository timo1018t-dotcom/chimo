// 販売条件(docs/sales-conditions.json)を、販売用の文書(release-src)の【要記入: …】に反映する。
//   node scripts/apply-conditions.mjs docs/sales-conditions.json --dry-run   どこがどう変わるか表示だけ
//   node scripts/apply-conditions.mjs docs/sales-conditions.json             反映する
// null の項目は何もしない。ラベルが違う【要記入】(実機の結果に依存するもの等)は触らない。
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const file = process.argv[2];
const dry = process.argv.includes('--dry-run');
if (!file) {
  console.error('使い方: node scripts/apply-conditions.mjs docs/sales-conditions.json [--dry-run]');
  process.exit(2);
}
const values = JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, ''));

// 値のキー → 置き換える【要記入: ラベル】
const MAP = {
  sellerName: ['販売者名', '販売者名(氏名または屋号)'],
  contact: ['お問い合わせ先'],
  price: ['価格'],
  refundPolicy: ['返金方針'],
  supportTerms: ['サポート期間と条件'],
  tokushohoUrl: ['特定商取引法に基づく表記の掲載先', '掲載先'],
  licenseRequestMethod: ['申請方法'],
  licenseRequestInfo: ['申請に必要な情報', '申請に必要な情報(例: note のユーザー名、購入日)'],
  issueEta: ['発行までの目安'],
  keyDelivery: ['キーの送付方法'],
  lostDeviceEta: ['対応の目安'],
  retention: ['保存期間'],
  deletionContact: ['依頼の窓口と方法'],
  governingLaw: ['準拠法'],
  court: ['管轄裁判所'],
  effectiveDate: ['施行日'],
  publishDate: ['公開日'],
  announceMethod: ['告知方法'],
  zipFileName: ['ZIP ファイル名'],
  userJsFileName: ['.user.js ファイル名'],
  demoVideoUrl: ['デモ動画のURLまたは埋め込み'],
  // 利用許諾・プライバシーポリシーの項目(販売条件フォームの回答)
  courtFinal: ['管轄裁判所'],
  liability: ['責任の上限(例: 利用者が支払った代金の額まで)を設ける場合はその内容'],
  minors: ['未成年の利用に関する方針'],
  noteInfo: ['note で取得する情報'],
  ipStore: ['保存しない/する'],
  region: ['Cloudflare の設定に基づく保存地域'],
  verifyMethod: ['確認方法'],
  security: ['通信の暗号化(HTTPS)など、安全管理措置の実態を確認して記入'],
  deletionRequest: ['依頼の窓口と方法'],
  sellerAndContact: ['事業者名・お問い合わせ先'],
  factsCheck: ['事実との一致を確認'],
  opsCheck: ['運用の確認'],
  legalNote: ['専門家の確認(みなし同意の有効性)'],
  tokushohoRef: ['特定商取引法に基づく表記の掲載先', '掲載先'],
  zipLink: ['ZIP ファイルのリンク(note の添付)'],
  iosVersionText: ['実機確認した iOS のバージョン'],
  installTime: ['実機で測った所要時間'],
};
// 改行や字下げを含むラベル(ファイルの折り返しで途中に改行が入っているもの)
const REGEX_MAP = {
  serviceEnd: [/【要記入\s*[:：]\s*事前の告知方法と\s*期間、終了時の対応\s*】/g],
};

const dir = 'release-src';
const targets = readdirSync(dir).filter((f) => /\.(txt|html|md)$/i.test(f)).map((f) => join(dir, f));
let total = 0;
for (const path of targets) {
  let text = readFileSync(path, 'utf8');
  let count = 0;
  for (const [key, labels] of Object.entries(MAP)) {
    const v = values[key];
    if (v === null || v === undefined || String(v).trim() === '') continue;
    for (const label of labels) {
      const esc = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`【要記入\\s*[:：]\\s*${esc}\\s*】`, 'g');
      text = text.replace(re, () => (count++, String(v).trim()));
    }
  }
  for (const [key, regexes] of Object.entries(REGEX_MAP)) {
    const v = values[key];
    if (v === null || v === undefined || String(v).trim() === '') continue;
    for (const re of regexes) text = text.replace(re, () => (count++, String(v).trim()));
  }
  if (count > 0) {
    console.log(`${dry ? '[dry-run] ' : ''}${path}: ${count} 件`);
    if (!dry) writeFileSync(path, text);
    total += count;
  }
}
console.log(`${dry ? '(反映はしていません) ' : ''}合計 ${total} 件を置き換え${dry ? 'ます' : 'ました'}`);
