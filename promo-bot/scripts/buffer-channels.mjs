// Buffer の組織とチャンネルを一覧にして、X のチャンネルID(service が twitter のもの)を探す。読み取りだけ。投稿はしない。
// 使い方(PowerShell): $env:BUFFER_API_TOKEN = "<Buffer の API キー>"; node scripts/buffer-channels.mjs
// API キーは、画面にも、ログにも、出さない。公式: https://developers.buffer.com/examples/get-channels.html
const token = process.env.BUFFER_API_TOKEN;
if (!token) { console.error('環境変数 BUFFER_API_TOKEN に、Buffer の API キー(Settings → API)を入れてから実行してください。'); process.exit(1); }

async function gql(query, variables) {
  const res = await fetch('https://api.buffer.com', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  const text = (await res.text()).split(token).join('***');
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`);
  const body = JSON.parse(text);
  if (body.errors) throw new Error(`GraphQL: ${JSON.stringify(body.errors).slice(0, 300)}`);
  return body.data;
}

const orgs = (await gql('query GetOrganizations { account { organizations { id name ownerEmail } } }')).account.organizations;
for (const o of orgs) {
  console.log(`\n組織: ${o.name}  (organizationId: ${o.id})`);
  const chans = (await gql(`query GetChannels { channels(input: { organizationId: ${JSON.stringify(o.id)} }) { id name displayName service isQueuePaused isDisconnected isLocked } }`)).channels;
  for (const c of chans) {
    const flags = [c.isDisconnected && '接続が切れている', c.isLocked && 'ロック中', c.isQueuePaused && 'キュー停止中'].filter(Boolean).join(' / ');
    console.log(`  ${c.service === 'twitter' ? '★X ' : '   '} channelId: ${c.id}   ${c.service}  ${c.displayName ?? c.name}${flags ? '  [' + flags + ']' : ''}`);
  }
}
console.log('\n★X の channelId を、BUFFER_CHANNEL_ID に登録します(docs/BUFFER_X.md)。');
