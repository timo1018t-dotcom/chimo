import type { RunState, Settings } from '../types';
import { PROFILE } from './profile';

export const DEFAULT_SETTINGS: Settings = {
  saleTime: PROFILE.defaultSaleTime, // 日本時間。Mellojoy 版(と Chrome 拡張)は 12:00、ちいかわマーケット版は 11:00
  days: [0, 1, 2, 3, 4, 5, 6],
  leadMinutes: 5,
  notifyLead: true,
  notifyStock: true,
  soundEnabled: true,
  autoPurchase: false,
};

export const IDLE_RUN: RunState = {
  running: false,
  mode: 'live',
  status: 'unset',
  startedAt: null,
  nextSaleAt: null,
  lastSaleAt: null,
  lastError: null,
};
