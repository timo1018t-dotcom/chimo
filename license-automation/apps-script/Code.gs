/**
 * Stock Assist Mobile ライセンス申請の自動化(Google Apps Script)
 *
 * 流れ:
 *   1. 購入者が Googleフォーム(有料エリアにリンク)で申請する(メールアドレス・note のユーザー名・購入日)
 *   2. このスクリプトが「申請管理」シートに記録し、販売者に「承認する/見送る」のリンクつきメールを送る。購入者には受付のメール
 *   3. 販売者が note の販売履歴で購入を確かめて「承認する」を押すと、認証サーバーでキーを発行し、購入者へメールで送る
 *
 * 守っていること:
 *   - 承認のページは「アクセスできるユーザー: 自分のみ」で公開する(販売者の Google アカウントでしか開けない)
 *   - メールのリンクを開いただけでは承認しない(確認ページのボタンを押したときだけ。メールのリンク先読みで誤って承認しない)
 *   - 認証サーバーへの要求は、合言葉(スクリプトのプロパティ AUTO_ISSUE_SECRET)の署名つき。合言葉はシートやコードに書かない
 *   - 平文のキーはシートに残さない(末尾4文字だけ)。キーは購入者へのメールにだけ書く
 *   - 同じ note のユーザー名には二度と発行しない(サーバー側でも、同じ購入の参照は 409 で断る)
 *
 * 設置の手順は ../SETUP.md を参照。
 */

var SHEET_NAME = '申請管理';
var PRODUCT_ID = 'stock-assist-mobile';
var HEADERS = ['受付日時', '申請ID', 'メールアドレス', 'noteのユーザー名', '購入のしかた', '購入日', '状態', '確認用トークン', '処理日時', 'キー末尾', 'ライセンスID', 'メモ'];
var COL = { at: 1, id: 2, email: 3, noteId: 4, method: 5, date: 6, status: 7, token: 8, doneAt: 9, hint: 10, licenseId: 11, memo: 12 };
var STATUS = { pending: '承認待ち', issued: '発行済み', rejected: '見送り', check: '要確認' };

// フォームの質問のタイトル(フォームを作るときは、この文字どおりにする)
var Q = {
  email: 'メールアドレス',
  noteId: 'note のユーザー名(@から始まるID)',
  method: '購入のしかた',
  date: '購入日',
};
var METHOD_GUEST = '会員登録せずに購入した(ゲスト購入)';

// ---------------------------------------------------------------- 設定
function props_() {
  var p = PropertiesService.getScriptProperties();
  return {
    apiBase: (p.getProperty('API_BASE') || 'https://assist-license.assist-tools-jp.workers.dev').replace(/\/+$/, ''),
    secret: p.getProperty('AUTO_ISSUE_SECRET') || '',
    sellerEmail: p.getProperty('SELLER_EMAIL') || Session.getEffectiveUser().getEmail(),
    sellerName: p.getProperty('SELLER_NAME') || 'ナリタ',
    supportEmail: p.getProperty('SUPPORT_EMAIL') || Session.getEffectiveUser().getEmail(),
    articleUrl: p.getProperty('ARTICLE_URL') || 'https://note.com/famous_turkey257/n/nd6cfcf910207',
  };
}

function sheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(SHEET_NAME);
  if (!sh) {
    sh = ss.insertSheet(SHEET_NAME);
    sh.appendRow(HEADERS);
    sh.setFrozenRows(1);
  }
  return sh;
}

// ---------------------------------------------------------------- 申請を受け付ける(フォーム送信のトリガー)
function onFormSubmit(e) {
  var v = (e && e.namedValues) || {};
  var get = function (title) {
    var x = v[title];
    return (Array.isArray(x) ? x[0] : x || '').toString().trim();
  };
  var c = props_();
  var email = get(Q.email);
  var guest = get(Q.method) === METHOD_GUEST;
  var noteId = normalizeNoteId_(get(Q.noteId));
  var date = get(Q.date);
  var sh = sheet_();
  var id = Utilities.getUuid().replace(/-/g, '').slice(0, 8);
  var token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');

  var problems = [];
  if (!isEmail_(email)) problems.push('メールアドレスの形が正しくありません');
  if (!guest && !noteId) problems.push('note のユーザー名が空か、形が正しくありません');
  var dup = !guest && noteId ? findIssuedByNoteId_(sh, noteId) : null;
  if (dup) problems.push('このユーザー名には、すでに発行済みです(申請ID ' + dup + ')');

  var status = problems.length > 0 ? STATUS.check : STATUS.pending;
  sh.appendRow([new Date(), id, email, noteId || (guest ? '(ゲスト購入)' : get(Q.noteId)), guest ? 'ゲスト' : 'ログイン', date, status, token, '', '', '', problems.join(' / ')]);

  // 販売者へ: 承認のリンクつき
  var url = ScriptApp.getService().getUrl();
  var lines = [
    'Stock Assist Mobile のライセンス申請が届きました。',
    '',
    '申請ID: ' + id,
    'note のユーザー名: ' + (guest ? '(ゲスト購入)' : noteId || get(Q.noteId)),
    '購入日: ' + (date || '(未入力)'),
    'メールアドレス: ' + email,
    problems.length > 0 ? '注意: ' + problems.join(' / ') : '',
    '',
    guest
      ? '【確認のしかた】ゲスト購入は販売履歴に名前が出ないことがあります。購入者に、note から届いた「ご購入が完了いたしました」メールの転送をお願いして確かめてください。'
      : '【確認のしかた】note のダッシュボード →「販売履歴」で、このユーザー名の購入があるか確かめてください。',
    '',
    '確かめられたら(キーを発行して、購入者へ自動で送ります):',
    url + '?a=approve&id=' + id + '&t=' + token,
    '',
    '見送る(購入者へ、確認できなかった旨をお送りします):',
    url + '?a=reject&id=' + id + '&t=' + token,
    '',
    '※ リンクを開くと確認の画面が出ます。ボタンを押すまで、何も行いません。',
  ].filter(function (x) { return x !== ''; });
  MailApp.sendEmail({ to: c.sellerEmail, subject: '[Stock Assist] ライセンス申請 ' + (guest ? '(ゲスト)' : noteId) + '(' + status + ')', body: lines.join('\n') });

  // 購入者へ: 受付のお知らせ(形が正しいときだけ)
  if (isEmail_(email)) {
    MailApp.sendEmail({
      to: email,
      subject: '【Stock Assist Mobile】ライセンス申請を受け付けました',
      body: [
        'Stock Assist Mobile をご購入いただき、ありがとうございます。',
        'ライセンスの申請を受け付けました(申請ID: ' + id + ')。',
        '',
        'note の販売記録で購入を確認でき次第、ライセンスキーをこのメールアドレスへお送りします(目安: 1〜2日以内)。',
        guest ? 'ゲスト購入の場合は、note から届いた「ご購入が完了いたしました」メールを、このメールへの返信で転送してください。確認が早くなります。' : '',
        '',
        'お問い合わせ: ' + c.supportEmail,
        '販売者: ' + c.sellerName,
      ].filter(function (x) { return x !== ''; }).join('\n'),
    });
  }
}

// ---------------------------------------------------------------- 承認のページ(販売者だけが開ける)
function doGet(e) {
  var p = (e && e.parameter) || {};
  var row = findRow_(p.id, p.t);
  var t = HtmlService.createTemplate(
    '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font-family:sans-serif;max-width:560px;margin:24px auto;padding:0 16px;line-height:1.7">' +
      '<h2>ライセンス申請</h2><div id="info"><?!= info ?></div>' +
      '<? if (canAct) { ?><p><button id="go" style="font-size:18px;padding:10px 18px"><?= label ?></button></p><p id="msg"></p>' +
      '<script>document.getElementById("go").onclick=function(){this.disabled=true;document.getElementById("msg").textContent="処理中…";google.script.run.withSuccessHandler(function(m){document.getElementById("msg").textContent=m}).withFailureHandler(function(err){document.getElementById("msg").textContent="失敗しました: "+err.message}).<?= fn ?>(<?!= JSON.stringify(id) ?>,<?!= JSON.stringify(tok) ?>)}</script><? } ?>' +
      '</body>',
  );
  // ページに埋め込むのは、シートと照合できた値だけ(リンクの文字をそのまま埋め込まない)
  t.id = row ? String(row.values[COL.id - 1]) : '';
  t.tok = row ? String(row.values[COL.token - 1]) : '';
  if (!row) {
    t.info = '<p>この申請は見つからないか、リンクが正しくありません。</p>';
    t.canAct = false;
  } else {
    var v = row.values;
    t.info =
      '<p>申請ID: ' + esc_(v[COL.id - 1]) + '<br>note のユーザー名: ' + esc_(v[COL.noteId - 1]) + '<br>購入日: ' + esc_(v[COL.date - 1]) + '<br>メールアドレス: ' + esc_(v[COL.email - 1]) + '<br>状態: <b>' + esc_(v[COL.status - 1]) + '</b>' +
      (v[COL.memo - 1] ? '<br>メモ: ' + esc_(v[COL.memo - 1]) : '') + '</p>';
    var open = v[COL.status - 1] === STATUS.pending || v[COL.status - 1] === STATUS.check;
    t.canAct = open && (p.a === 'approve' || p.a === 'reject');
    t.label = p.a === 'approve' ? '販売履歴で確認できたので、キーを発行して送る' : '確認できなかったので、見送る(購入者へ連絡)';
    t.fn = p.a === 'approve' ? 'approve' : 'reject';
    if (!open) t.info += '<p>この申請は、すでに処理済みです。</p>';
  }
  return t.evaluate().setTitle('ライセンス申請').addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** 承認: キーを発行して、購入者へ送る */
function approve(id, token) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var row = findRow_(id, token);
    if (!row) return 'この申請は見つかりません。';
    var v = row.values;
    var st = v[COL.status - 1];
    if (st !== STATUS.pending && st !== STATUS.check) return 'この申請は、すでに処理済みです(' + st + ')。';
    var c = props_();
    if (c.secret.length < 32) return 'スクリプトのプロパティ AUTO_ISSUE_SECRET が設定されていません。';
    var guest = v[COL.method - 1] === 'ゲスト';
    var noteId = String(v[COL.noteId - 1]);
    var ref = guest ? 'note-guest-' + v[COL.id - 1] : 'note-' + noteId;
    var r = issueLicense_(c, ref, 'apps-script ' + v[COL.id - 1]);
    var sh = sheet_();
    if (r.status === 201 && r.body && r.body.key) {
      sendKey_(c, String(v[COL.email - 1]), r.body.key, String(v[COL.id - 1]));
      sh.getRange(row.index, COL.status).setValue(STATUS.issued);
      sh.getRange(row.index, COL.doneAt).setValue(new Date());
      sh.getRange(row.index, COL.hint).setValue(String(r.body.keyHint || '').slice(-4));
      sh.getRange(row.index, COL.licenseId).setValue(String(r.body.id || ''));
      return '発行して、購入者へ送りました(キーの末尾 ' + String(r.body.keyHint || '').slice(-4) + ')。';
    }
    var why = r.status === 409 ? 'この購入の参照(' + ref + ')には、すでに発行済みです' : r.status === 429 ? '本日の自動発行の上限に達しました' : r.status === 401 ? '合言葉が一致しません(AUTO_ISSUE_SECRET を確認)' : 'サーバーの応答 ' + r.status + ' ' + JSON.stringify(r.body).slice(0, 120);
    sh.getRange(row.index, COL.status).setValue(STATUS.check);
    sh.getRange(row.index, COL.memo).setValue(String(v[COL.memo - 1] || '') + ' / 承認時: ' + why);
    return '発行できませんでした: ' + why + '。購入者へは何も送っていません。';
  } finally {
    lock.releaseLock();
  }
}

/** 見送り: 購入者へ、確認できなかった旨を送る */
function reject(id, token) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var row = findRow_(id, token);
    if (!row) return 'この申請は見つかりません。';
    var v = row.values;
    var st = v[COL.status - 1];
    if (st !== STATUS.pending && st !== STATUS.check) return 'この申請は、すでに処理済みです(' + st + ')。';
    var c = props_();
    MailApp.sendEmail({
      to: String(v[COL.email - 1]),
      subject: '【Stock Assist Mobile】ライセンス申請について(確認のお願い)',
      body: [
        'ライセンスの申請(申請ID: ' + v[COL.id - 1] + ')について、note の販売記録で購入を確認できませんでした。',
        'お手数ですが、このメールへの返信で、note のユーザー名と購入日、または note から届いた「ご購入が完了いたしました」メールの転送をお送りください。確認でき次第、ライセンスキーをお送りします。',
        '',
        'お問い合わせ: ' + c.supportEmail,
        '販売者: ' + c.sellerName,
      ].join('\n'),
    });
    var sh = sheet_();
    sh.getRange(row.index, COL.status).setValue(STATUS.rejected);
    sh.getRange(row.index, COL.doneAt).setValue(new Date());
    return '見送りにして、購入者へ確認のお願いを送りました。';
  } finally {
    lock.releaseLock();
  }
}

// ---------------------------------------------------------------- 認証サーバーとメール
function issueLicense_(c, ref, note) {
  var body = JSON.stringify({ productId: PRODUCT_ID, purchaseReference: ref, note: note });
  var ts = String(Math.floor(Date.now() / 1000));
  var res = UrlFetchApp.fetch(c.apiBase + '/api/v1/hook/issue', {
    method: 'post',
    contentType: 'application/json',
    payload: body,
    headers: { 'X-SA-Timestamp': ts, 'X-SA-Signature': hmacHex_(c.secret, ts + '.' + body) },
    muteHttpExceptions: true,
  });
  var parsed = {};
  try {
    parsed = JSON.parse(res.getContentText() || '{}');
  } catch (err) {
    parsed = {};
  }
  return { status: res.getResponseCode(), body: parsed };
}

function sendKey_(c, to, key, id) {
  MailApp.sendEmail({
    to: to,
    subject: '【Stock Assist Mobile】ライセンスキーのお知らせ',
    body: [
      'Stock Assist Mobile をご購入いただき、ありがとうございます。',
      'ライセンスキーをお送りします(申請ID: ' + id + ')。',
      '',
      'ライセンスキー: ' + key,
      '',
      '【使い方】',
      '1. note の記事から製品ファイル(ZIP)をダウンロードし、「インストール手順.pdf」のとおりに入れる',
      '2. Safari で対象のお店のページを開くと「ライセンス認証」の画面が出るので、上のキーを入れて「認証する」をタップ',
      '3. 「認証しました。」と出れば完了です',
      '',
      '・ライセンスは1つで1台の iPhone(の Safari)です。他の人に教えたり、共有したりしないでください。',
      '・機種変更のしかたは「ライセンス認証マニュアル.pdf」にあります。',
      '・このメールは大切に保管してください。',
      '',
      '記事: ' + c.articleUrl,
      'お問い合わせ: ' + c.supportEmail,
      '販売者: ' + c.sellerName,
    ].join('\n'),
  });
}

// ---------------------------------------------------------------- 小さな部品(テストあり: ../test/code.test.mjs)
function hmacHex_(secret, message) {
  var bytes = Utilities.computeHmacSha256Signature(message, secret, Utilities.Charset.UTF_8);
  return bytes.map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
}

function normalizeNoteId_(raw) {
  var s = String(raw || '').replace(/\s+/g, '').replace(/^https?:\/\/note\.com\//, '').replace(/^@+/, '').replace(/\/.*$/, '');
  return /^[A-Za-z0-9_]{2,40}$/.test(s) ? '@' + s : '';
}

function isEmail_(s) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s || '')) && String(s).length <= 200;
}

function esc_(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (ch) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]; });
}

function findRow_(id, token) {
  if (!id || !token || !/^[0-9a-f]{8}$/.test(String(id))) return null;
  var sh = sheet_();
  var last = sh.getLastRow();
  if (last < 2) return null;
  var data = sh.getRange(2, 1, last - 1, HEADERS.length).getValues();
  for (var i = 0; i < data.length; i++) {
    if (String(data[i][COL.id - 1]) === String(id)) {
      return safeEqual_(String(data[i][COL.token - 1]), String(token)) ? { index: i + 2, values: data[i] } : null;
    }
  }
  return null;
}

function findIssuedByNoteId_(sh, noteId) {
  var last = sh.getLastRow();
  if (last < 2) return null;
  var data = sh.getRange(2, 1, last - 1, HEADERS.length).getValues();
  for (var i = 0; i < data.length; i++) {
    if (String(data[i][COL.noteId - 1]).toLowerCase() === noteId.toLowerCase() && data[i][COL.status - 1] === STATUS.issued) return String(data[i][COL.id - 1]);
  }
  return null;
}

function safeEqual_(a, b) {
  if (a.length !== b.length) return false;
  var x = 0;
  for (var i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return x === 0;
}
