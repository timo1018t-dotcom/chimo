import { LicenseClient } from '../../src/license/client/client';
import { createKeyStore, type KeyStore } from '../../src/license/client/keystore';
import { NetworkError, type Transport } from '../../src/license/client/transport';
import { createKv, type Kv } from '../../src/mobile/storage/kv';
import type { Rig } from './harness';

/** サーバーのハンドラを直接呼ぶ通信(ネットワーク不通・IP 切り替えも再現できる) */
export function localTransport(rig: Rig, ctl: { down: boolean; ip: string; sent: { url: string; body: Record<string, unknown> }[] }): Transport {
  return {
    kind: 'fetch',
    async post(url, body) {
      if (ctl.down) throw new NetworkError('down');
      ctl.sent.push({ url, body: body as Record<string, unknown> });
      const res = await rig.handler(new Request(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-ip': ctl.ip }, body: JSON.stringify(body) }));
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    },
  };
}

export interface Device {
  kv: Kv;
  keyStore: KeyStore;
  client: LicenseClient;
  net: { down: boolean; ip: string; sent: { url: string; body: Record<string, unknown> }[] };
}

/** 1台の端末(保存領域・鍵・通信)をまるごと作る */
export function makeDevice(rig: Rig, o: { kv?: Kv; ip?: string; productId?: string; serverPublicJwk?: JsonWebKey } = {}): Device {
  const kv = o.kv ?? createKv({});
  const keyStore = createKeyStore(kv, undefined);
  const net = { down: false, ip: o.ip ?? '203.0.113.50', sent: [] as { url: string; body: Record<string, unknown> }[] };
  const client = new LicenseClient({
    kv,
    keyStore,
    transport: localTransport(rig, net),
    apiBase: 'https://license.test',
    productId: o.productId ?? 'stock-assist-mobile',
    serverPublicJwk: o.serverPublicJwk ?? rig.pubJwk,
    now: () => rig.clock.t,
  });
  return { kv, keyStore, client, net };
}
