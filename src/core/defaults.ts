import type { RunState, Settings } from '../types';

export const DEFAULT_SETTINGS: Settings = {
  saleTime: '12:00', // 日本時間
  days: [0, 1, 2, 3, 4, 5, 6],
  leadMinutes: 5,
  notifyLead: true,
  notifyStock: true,
  soundEnabled: true,
};

export const IDLE_RUN: RunState = {
  running: false,
  mode: 'live',
  status: 'unset',
  startedAt: null,
  nextSaleAt: null,
  lastError: null,
};
