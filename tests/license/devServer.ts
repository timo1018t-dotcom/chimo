import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { makeRig, type Rig } from './harness';

/** 認証サーバー(本番と同じコード)をローカルで HTTP サーバーとして動かす。実機に近い通信(CORS を含む)を試せる。 */
export interface DevServer {
  url: string;
  rig: Rig;
  requests: { method: string; path: string }[];
  close(): Promise<void>;
}

export async function startLicenseServer(): Promise<DevServer> {
  // ブラウザ側の時計(実際の現在時刻)と合わせる。固定日付にすると、時間が経ったときにトークンの期限切れでテストが落ちる。
  const rig = await makeRig(Date.now());
  const requests: DevServer['requests'] = [];
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks);
    const url = `http://${req.headers.host}${req.url}`;
    requests.push({ method: req.method ?? '', path: req.url ?? '' });
    const r = await rig.handler(new Request(url, { method: req.method ?? 'GET', headers: req.headers as Record<string, string>, ...(body.length ? { body } : {}) }));
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    rig,
    requests,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
