import { findAdapter } from '../adapters';
import type { FlowState } from '../types';
import type { CtxResponse, Request, Response } from '../types/messages';
import { Controller, type Bridge } from './controller';

async function send<T>(req: Request): Promise<T | null> {
  try {
    const res = (await chrome.runtime.sendMessage(req)) as Response<T> | undefined;
    return res && res.ok ? res.data : null;
  } catch {
    return null; // 拡張機能が更新・再読み込みされた直後など。何もしない。
  }
}

export const chromeBridge: Bridge = {
  async ctx() {
    const r = await send<CtxResponse>({ t: 'ctx' });
    return (
      r ?? {
        active: false,
        product: null,
        flow: null,
        run: { running: false, mode: 'live', status: 'unset', startedAt: null, nextSaleAt: null, lastSaleAt: null, lastError: null },
      }
    );
  },
  flow: (patch, status, log) => {
    const req: Request = { t: 'flow', patch };
    if (status) (req as Extract<Request, { t: 'flow' }>).status = status;
    if (log) (req as Extract<Request, { t: 'flow' }>).log = log;
    return send<FlowState>(req);
  },
  async notify(key, title, message, kind, markT5) {
    const req: Request = { t: 'notify', key, title, message, kind };
    if (markT5) (req as Extract<Request, { t: 'notify' }>).markT5 = true;
    return (await send<boolean>(req)) ?? false;
  },
  async halt(code, reason) {
    await send({ t: 'halt', code, reason });
  },
};

/**
 * ページに読み込まれたとき、対応アダプターがあり、かつ待機中であれば購入アシストを開始する。
 * 待機中でなければ何もしない(ページの内容を読み取らない)。
 */
export async function bootContent(win: Window = window): Promise<Controller | null> {
  const adapter = findAdapter(win.location.href);
  if (!adapter) return null;
  const controller = new Controller({
    adapter,
    doc: win.document,
    href: () => win.location.href,
    bridge: chromeBridge,
    navigate: (url) => win.location.assign(url),
  });
  await controller.start();
  return controller;
}
