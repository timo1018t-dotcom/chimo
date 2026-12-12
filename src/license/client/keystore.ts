import type { Kv } from '../../mobile/storage/kv';

/**
 * インストール固有の鍵ペア(ECDSA P-256)の保管。
 *
 * 第一候補: 非抽出(extractable:false)の鍵を IndexedDB に保存する。
 *   - CryptoKey は構造化複製で IndexedDB に保存でき、秘密鍵を JavaScript から取り出せない。
 *   - ただし IndexedDB は「いま開いているページのオリジン」に属する。Userscripts のスクリプトが動く
 *     ページ(対象サイト)側のスクリプトからも、同じ保存領域は理論上アクセスできる点に注意(docs/LICENSE_ARCHITECTURE.md)。
 * 代替: IndexedDB が使えない環境では、鍵(JWK)を GM ストレージに保存する(抽出可能。耐性は下がる)。
 *
 * 実機の Safari/Userscripts で、どの方式が使えるかは診断(kind)で確認する。
 */
export type KeyStoreKind = 'indexeddb-nonextractable' | 'jwk-in-storage' | 'memory';

export interface InstallKey {
  kind: KeyStoreKind;
  publicJwk: JsonWebKey;
  sign(data: Uint8Array): Promise<Uint8Array>;
}

export interface KeyStore {
  /** 既存の鍵を読み込む。無ければ null */
  load(): Promise<InstallKey | null>;
  /** 新しい鍵ペアを作って保存する */
  create(): Promise<InstallKey>;
  /** 鍵を消す(登録解除時) */
  clear(): Promise<void>;
}

const DB_NAME = 'stock-assist-license';
const STORE = 'keys';
const KEY_ID = 'install-key-v1';
const ECDSA = { name: 'ECDSA', namedCurve: 'P-256' } as const;
const SIGN = { name: 'ECDSA', hash: 'SHA-256' } as const;

function wrap(kind: KeyStoreKind, publicJwk: JsonWebKey, priv: CryptoKey): InstallKey {
  return {
    kind,
    publicJwk,
    sign: async (data) => new Uint8Array(await crypto.subtle.sign(SIGN, priv, data as BufferSource)),
  };
}

const minimal = (j: JsonWebKey): JsonWebKey => ({ kty: 'EC', crv: 'P-256', x: j.x, y: j.y });

// ------------------------------------------------------------------ IndexedDB
function openDb(idb: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = idb.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('idb blocked'));
  });
}
function idbGet<T>(db: IDBDatabase, key: string): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const r = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
    r.onsuccess = () => resolve(r.result as T | undefined);
    r.onerror = () => reject(r.error);
  });
}
function idbPut(db: IDBDatabase, key: string, value: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
function idbDelete(db: IDBDatabase, key: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

interface StoredPair {
  privateKey: CryptoKey;
  publicJwk: JsonWebKey;
}

/**
 * 鍵の保管庫を作る。
 * idb が使えて、かつ非抽出鍵を実際に書き込み・読み戻せたときだけ IndexedDB 方式を使い、
 * そうでなければ GM ストレージ(JWK)、それも無理ならメモリ(再起動で消える)にする。
 */
export function createKeyStore(kv: Kv, idb: IDBFactory | undefined = typeof indexedDB === 'undefined' ? undefined : indexedDB): KeyStore {
  async function viaIdb<T>(fn: (db: IDBDatabase) => Promise<T>): Promise<T | null> {
    if (!idb) return null;
    let db: IDBDatabase | null = null;
    try {
      db = await openDb(idb);
      return await fn(db);
    } catch {
      return null;
    } finally {
      db?.close();
    }
  }
  let memory: InstallKey | null = null;

  return {
    async load() {
      const pair = await viaIdb((db) => idbGet<StoredPair>(db, KEY_ID));
      if (pair?.privateKey && pair.publicJwk) return wrap('indexeddb-nonextractable', pair.publicJwk, pair.privateKey);
      const jwk = await kv.get<{ priv: JsonWebKey; pub: JsonWebKey } | null>('install-key-jwk', null);
      if (jwk?.priv && jwk.pub) {
        const priv = await crypto.subtle.importKey('jwk', jwk.priv, ECDSA, false, ['sign']);
        return wrap('jwk-in-storage', jwk.pub, priv);
      }
      return memory;
    },

    async create() {
      // 1) 非抽出鍵 + IndexedDB
      const pair = (await crypto.subtle.generateKey(ECDSA, false, ['sign', 'verify'])) as CryptoKeyPair;
      const publicJwk = minimal(await crypto.subtle.exportKey('jwk', pair.publicKey));
      const stored = await viaIdb(async (db) => {
        await idbPut(db, KEY_ID, { privateKey: pair.privateKey, publicJwk } satisfies StoredPair);
        const back = await idbGet<StoredPair>(db, KEY_ID); // 読み戻して、本当に保存できたか確認する
        return back?.privateKey ? true : null;
      });
      if (stored) return wrap('indexeddb-nonextractable', publicJwk, pair.privateKey);

      // 2) 代替: 抽出可能な鍵を GM ストレージへ
      const ext = (await crypto.subtle.generateKey(ECDSA, true, ['sign', 'verify'])) as CryptoKeyPair;
      const priv = await crypto.subtle.exportKey('jwk', ext.privateKey);
      const pub = minimal(await crypto.subtle.exportKey('jwk', ext.publicKey));
      try {
        await kv.set('install-key-jwk', { priv, pub });
        if (kv.kind !== 'memory') return wrap('jwk-in-storage', pub, ext.privateKey);
      } catch {
        /* メモリへ */
      }
      memory = wrap('memory', pub, ext.privateKey);
      return memory;
    },

    async clear() {
      await viaIdb((db) => idbDelete(db, KEY_ID));
      await kv.del('install-key-jwk');
      memory = null;
    },
  };
}
