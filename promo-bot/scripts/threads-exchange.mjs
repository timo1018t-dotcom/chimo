// Threads の「認可コード(または短期トークン)」→「長期トークン(約60日)」への交換(所有者が実行する。この作業はAIでは行わない)。
// トークンは標準出力にだけ出すので、画面に出さずに wrangler secret にパイプで渡せる:
//   node scripts/threads-exchange.mjs | npx wrangler secret put THREADS_TOKEN
// 聞かれる内容(標準エラー側に出る):
//   Threads アプリID / Threads アプリのシークレット / リダイレクトURI / 認可コード(ブラウザのアドレス欄の URL を丸ごと貼ってよい)
// すでに短期トークンを持っている場合は、環境変数 THREADS_SHORT_TOKEN に入れておくと、認可コードの手順を飛ばす。
// 履歴に残したくない場合は、THREADS_APP_ID / THREADS_APP_SECRET / THREADS_REDIRECT_URI / THREADS_AUTH_CODE も環境変数で渡せる(終わったら消す)。
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';

// 1問ごとに入力欄を作る。秘密の値(シークレット・認可コード)は、出力を捨てる入力欄で受けるので、
// 打っても貼り付けても画面に出ない(出力が、どこにも書かれないため)。
const sink = new Writable({ write(_chunk, _enc, cb) { cb(); } });
const ask = async (envName, label, hidden = false) => {
  if (process.env[envName]) return process.env[envName];
  // 問いかけは改行で終える(入力欄の描き直しで、同じ行が消されるため)
  process.stderr.write(hidden ? `${label}(入力は画面に表示されません。貼り付けて Enter)\n` : `${label}\n`);
  const rl = createInterface({ input: process.stdin, output: hidden ? sink : process.stderr, terminal: process.stdin.isTTY ? true : undefined });
  try {
    return (await rl.question('')).trim();
  } finally {
    rl.close();
    if (hidden) process.stderr.write('  (受け取りました)\n');
  }
};
const askHidden = (envName, label) => ask(envName, label, true);

const secret = await askHidden('THREADS_APP_SECRET', 'Threads アプリのシークレット:');
if (/^https?:|[/?=#]/.test(secret)) {
  console.error('入力されたものは、シークレットではなく URL のようです。シークレットは、Meta の Threads 設定画面の「Threadsのapp secret」(「表示」を押すと出る英数字)です。認可コードは、次の問いかけで入れます。');
  process.exit(1);
}
if (!/^[0-9a-f]{32}$/i.test(secret)) console.error('(注意: Threads のシークレットは、ふつう32桁の英数字です。違う場合は、このあとの交換が失敗します)');
// サーバーの返す文章に、入力した値が混ざることがあるので、画面に出す前に伏せる
const mask = (s, ...secrets) => secrets.filter(Boolean).reduce((t, v) => String(t).split(v).join('***'), String(s ?? ''));
let shortToken = process.env.THREADS_SHORT_TOKEN;

if (!shortToken) {
  const appId = await ask('THREADS_APP_ID', 'Threads アプリID: ');
  const redirectUri = await ask('THREADS_REDIRECT_URI', 'リダイレクトURI(アプリの設定に入れたものと完全に同じ): ');
  let code = await askHidden('THREADS_AUTH_CODE', '認可コード(または、リダイレクト後のアドレス欄のURLを丸ごと):');
  try { code = new URL(code).searchParams.get('code') ?? code; } catch { /* URL ではなく、コードそのもの */ }
  code = code.replace(/#_$/, ''); // 末尾の「#_」はコードの一部ではない
  const res = await fetch('https://graph.threads.com/oauth/access_token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: appId, client_secret: secret, grant_type: 'authorization_code', redirect_uri: redirectUri, code }).toString(),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) {
    console.error(`短期トークンの取得に失敗しました: HTTP ${res.status} ${mask(body?.error_message ?? body?.error?.message ?? '', secret, code, shortToken).slice(0, 120)}`);
    console.error('(認可コードは1時間・1回しか使えません。リダイレクトURIが設定と完全に一致しているかも確認してください)');
    process.exit(1);
  }
  shortToken = body.access_token;
}

const url =`https://graph.threads.com/access_token?grant_type=th_exchange_token&client_secret=${encodeURIComponent(secret)}&access_token=${encodeURIComponent(shortToken)}`;
const res = await fetch(url);
const body = await res.json().catch(() => ({}));
if (!res.ok || !body.access_token) {
  console.error(`長期トークンへの交換に失敗しました: HTTP ${res.status} ${mask(body?.error?.message ?? '', secret, shortToken).slice(0, 120)}`);
  process.exit(1);
}
console.error(`交換できました(有効 ${Math.round((body.expires_in ?? 0) / 86400)} 日)。標準出力のトークンが wrangler secret put に渡ります。`);
process.stdout.write(body.access_token);
