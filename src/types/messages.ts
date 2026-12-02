import type { ErrorCode, FlowState, Product, RunState, Settings, StockStatus, Timestamps } from './index';
import type { NewLog } from '../core/log';

export interface AppState {
  settings: Settings;
  product: Product | null;
  run: RunState;
  flow: FlowState | null;
  version: string;
}

export type Request =
  // --- サイドパネル → バックグラウンド ---
  | { t: 'state' }
  | { t: 'saveSettings'; settings: Settings }
  | { t: 'saveProduct'; product: Product | null }
  | { t: 'start'; mode: 'live' | 'demo'; demoProduct?: Product }
  | { t: 'stop' }
  | { t: 'openProduct' }
  | { t: 'testSound' }
  | { t: 'clearLogs' }
  | { t: 'resetAll' }
  | { t: 'exportSettings' }
  | { t: 'importSettings'; json: string }
  // --- コンテンツスクリプト → バックグラウンド ---
  | { t: 'ctx' }
  | { t: 'flow'; patch: FlowPatch; status?: StockStatus; log?: NewLog }
  | { t: 'notify'; key: string; title: string; message: string; kind: NotifyKind; markT5?: boolean }
  | { t: 'halt'; code: ErrorCode; reason: string };

export type NotifyKind = 'stock' | 'checkout' | 'queue' | 'payment' | 'manual' | 'error' | 'lead' | 'sale';

export type FlowPatch = Partial<Omit<FlowState, 'timestamps'>> & { timestamps?: Timestamps };

export interface ValidationError {
  ok: false;
  errors: Record<string, string>;
}

export interface CtxResponse {
  active: boolean;
  product: Product | null;
  flow: FlowState | null;
  run: RunState;
}

export type Response<T = unknown> = { ok: true; data: T } | { ok: false; errors?: Record<string, string>; message?: string };
