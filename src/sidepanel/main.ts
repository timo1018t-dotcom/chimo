import { findAdapter } from '../adapters';
import { ERROR_GUIDE } from '../core/errors';
import { toCSV, toJSON } from '../core/log';
import { formatCountdown } from '../core/scheduler';
import type { LogEntry, Product, Settings, StockStatus } from '../types';
import type { AppState, Request, Response } from '../types/messages';
import { resetAll as resetMock } from '../../mock-store/src/state';

type Tab = 'assist' | 'settings' | 'logs';

const STATUS_LABEL: Record<StockStatus, string> = {
  unset: '未設定',
  waiting: '待機中',
  out_of_stock: '在庫なし',
  in_stock: '在庫あり',
  needs_check: '確認が必要',
  ended: '販売終了',
  error: 'エラー',
  stopped: '停止中',
};
const STATUS_TONE: Record<StockStatus, 'ok' | 'warn' | 'stop' | 'idle'> = {
  unset: 'idle',
  waiting: 'ok',
  out_of_stock: 'ok',
  in_stock: 'ok',
  needs_check: 'warn',
  ended: 'stop',
  error: 'stop',
  stopped: 'stop',
};
const STEP_LABEL: Record<string, string> = {
  watching: '在庫を待っています',
  detected: '在庫を検知しました',
  confirmed: '商品を確認しました',
  carted: 'カートに追加しました',
  checkout: 'チェックアウトに進みました',
  queued: '順番待ちです',
  handoff: '支払い画面です',
  done: '支払い画面に到達しました。決済はご自身で行ってください',
  stopped: '停止しました',
};
const DAY_NAMES = ['日', '月', '火', '水', '木', '金', '土'];

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, string | boolean> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = String(v);
    else if (typeof v === 'boolean') {
      if (v) e.setAttribute(k, '');
    } else e.setAttribute(k, v);
  }
  for (const c of children) e.append(c);
  return e;
}

async function send<T = unknown>(req: Request): Promise<Response<T>> {
  return (await chrome.runtime.sendMessage(req)) as Response<T>;
}

function download(filename: string, text: string, mime: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = el('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const root = document.getElementById('root') as HTMLElement;
let tab: Tab = 'assist';
let state: AppState | null = null;
let logs: LogEntry[] = [];
let countdownTimer: ReturnType<typeof setInterval> | null = null;
let flash: { tone: 'ok' | 'warn' | 'stop'; text: string } | null = null;
/** 設定タブの入力途中の内容を保持(ストレージ更新による再描画で消えないように) */
let draft: Record<string, string | boolean> | null = null;
let fieldErrors: Record<string, string> = {};

async function refresh(): Promise<void> {
  const res = await send<AppState>({ t: 'state' });
  if (res.ok) state = res.data;
  const stored = (await chrome.storage.local.get('logs')) as { logs?: LogEntry[] };
  logs = stored.logs ?? [];
  // 設定の入力中に再描画すると入力位置が失われるため、入力中は描画を見送る
  if (tab === 'settings' && document.activeElement instanceof HTMLInputElement) return;
  render();
}

function render(): void {
  if (!state) return;
  const s = state;
  root.replaceChildren(
    el('header', { class: 'app' }, el('h1', {}, 'Stock Assist'), el('small', {}, `非公式の購入アシストツール v${s.version}`)),
    renderTabs(),
    el('section', { class: 'panel', id: `panel-${tab}`, role: 'tabpanel' }, ...(tab === 'assist' ? renderAssist(s) : tab === 'settings' ? renderSettings(s) : renderLogs())),
  );
  updateCountdown();
}

function renderTabs(): HTMLElement {
  const defs: [Tab, string][] = [
    ['assist', '購入アシスト'],
    ['settings', '設定'],
    ['logs', 'ログ'],
  ];
  const nav = el('nav', { class: 'tabs', role: 'tablist' });
  for (const [id, label] of defs) {
    const b = el('button', { id: `tab-${id}`, role: 'tab', 'aria-selected': String(tab === id) }, label);
    b.addEventListener('click', () => {
      tab = id;
      flash = null;
      render();
    });
    nav.append(b);
  }
  return nav;
}

// ---------------------------------------------------------------- タブ1: 購入アシスト
function renderAssist(s: AppState): Node[] {
  const out: Node[] = [];
  const { run } = s;
  const product = s.activeProduct;
  const adapter = product ? findAdapter(product.url) : null;
  const status: StockStatus = product ? run.status : 'unset';

  if (flash) out.push(el('div', { class: `alert ${flash.tone}`, role: 'status' }, flash.text));

  if (run.lastError && !run.running) {
    const g = ERROR_GUIDE[run.lastError];
    out.push(el('div', { class: 'alert stop', id: 'error-box', role: 'alert' }, el('strong', {}, g.title), el('br'), g.solution));
  }

  out.push(
    el(
      'div',
      { class: 'card' },
      el('h2', {}, run.mode === 'demo' && run.running ? '登録商品(デモ中)' : '登録商品'),
      el('div', { class: 'name', id: 'product-name' }, product?.name || '未設定です。「設定」タブで登録してください'),
      el('p', { class: 'note' }, adapter ? `対応サイト: ${adapter.label}` : product ? 'このサイトは自動対応していません(通知のみ)' : ''),
    ),
  );

  const open = el('button', { class: 'btn sub', id: 'btn-open' }, '商品ページを開く');
  if (!product) open.setAttribute('disabled', '');
  open.addEventListener('click', () => void send({ t: 'openProduct' }));
  out.push(open);

  out.push(
    el(
      'div',
      { class: 'card' },
      el('h2', {}, '次の販売開始まで'),
      el('div', { class: 'count', id: 'countdown' }, '--:--:--'),
      el('div', { class: 'note', id: 'sale-time' }, `毎日(設定した曜日) ${s.settings.saleTime} (日本時間)`),
    ),
  );

  out.push(
    el(
      'div',
      { class: 'card' },
      el('h2', {}, '状態'),
      el('span', { class: `badge ${STATUS_TONE[status]}`, id: 'status' }, STATUS_LABEL[status]),
      el('p', { class: 'note', id: 'step' }, run.running ? (STEP_LABEL[s.flow?.step ?? 'watching'] ?? '') : s.flow && s.flow.step === 'done' ? (STEP_LABEL['done'] ?? '') : ''),
    ),
  );

  if (run.running) {
    const stop = el('button', { class: 'btn stop', id: 'btn-stop' }, '停止する');
    stop.addEventListener('click', async () => {
      await send({ t: 'stop' });
      await refresh();
    });
    out.push(stop);
  } else {
    const start = el('button', { class: 'btn', id: 'btn-start' }, '待機を開始');
    start.addEventListener('click', async () => {
      flash = null;
      const r = await send({ t: 'start', mode: 'live' });
      if (!r.ok) flash = { tone: 'stop', text: r.message ?? '開始できませんでした' };
      await refresh();
    });
    out.push(start);
  }

  const demo = el('button', { class: 'btn pink', id: 'btn-demo' }, 'テストモードで体験(模擬サイト)');
  if (run.running) demo.setAttribute('disabled', '');
  demo.addEventListener('click', startDemo);
  out.push(demo);

  out.push(
    el(
      'p',
      { class: 'note' },
      '【動かない条件】PCがスリープ中・電源オフ、またはChromeを完全に終了している間は通知されません。販売開始時刻ちょうどの動作は保証できません。購入の成功も保証しません。決済はご自身で行います。',
    ),
  );
  return out;
}

async function startDemo(): Promise<void> {
  flash = null;
  // 模擬サイトの状態を初期化し、10秒後に在庫が復活するように設定する
  resetMock({ restockAt: Date.now() + 10_000, qty: 5, perOrderLimit: 2, queueSec: 2 });
  const demoProduct: Product = {
    id: 'demo',
    name: '限定ぬいぐるみ「ステラ」(模擬商品)',
    url: chrome.runtime.getURL('mock-store/product.html?id=limited-01'),
    quantity: 1,
    maxPrice: 5000,
    enabled: true,
  };
  const r = await send({ t: 'start', mode: 'demo', demoProduct });
  if (!r.ok) {
    flash = { tone: 'stop', text: r.message ?? 'デモを開始できませんでした' };
  } else {
    await send({ t: 'openProduct' });
    flash = { tone: 'ok', text: 'デモを開始しました。模擬サイトが約10秒後に「在庫あり」になります。' };
  }
  await refresh();
}

function updateCountdown(): void {
  const c = document.getElementById('countdown');
  if (!c || !state) return;
  const { run } = state;
  if (run.running && run.mode === 'live' && run.nextSaleAt) c.textContent = formatCountdown(run.nextSaleAt - Date.now());
  else if (run.running && run.mode === 'demo') c.textContent = 'デモ中';
  else c.textContent = '--:--:--';
}

// ---------------------------------------------------------------- タブ2: 設定
function field(id: string, label: string, type: string, value: string, extra: Record<string, string> = {}): HTMLElement {
  const input = el('input', { id, type, value, ...extra });
  input.addEventListener('input', () => {
    draft = { ...(draft ?? {}), [id]: input.value };
  });
  return el('label', { class: 'field' }, label, input, el('div', { class: 'err', id: `${id}-err`, role: 'alert' }, fieldErrors[id.replace('f-', '')] ?? ''));
}

function renderSettings(s: AppState): Node[] {
  const p = s.product;
  const d = draft ?? {};
  const v = (k: string, fallback: string) => String(d[k] ?? fallback);
  const days = (d['days'] as unknown as number[] | undefined) ?? s.settings.days;
  const out: Node[] = [];
  if (flash) out.push(el('div', { class: `alert ${flash.tone}`, id: 'flash', role: 'status' }, flash.text));

  out.push(
    el('div', { class: 'card' }, el('h2', {}, '商品'),
      field('f-url', '商品URL(https://〜)', 'text', v('f-url', p?.url ?? ''), { placeholder: 'https://www.example.com/products/...' }),
      field('f-name', '商品名', 'text', v('f-name', p?.name ?? '')),
      field('f-quantity', '希望数量', 'number', v('f-quantity', String(p?.quantity ?? 1)), { min: '1', max: '99' }),
      field('f-maxPrice', '価格の上限(円・1点あたり。空欄で上限なし)', 'number', v('f-maxPrice', p?.maxPrice == null ? '' : String(p.maxPrice)), { min: '1' }),
    ),
  );

  const enabled = el('input', { type: 'checkbox', id: 'f-enabled' });
  enabled.checked = Boolean(d['f-enabled'] ?? p?.enabled ?? true);
  enabled.addEventListener('change', () => (draft = { ...(draft ?? {}), 'f-enabled': enabled.checked }));
  out.push(el('label', { class: 'check' }, enabled, 'この商品を有効にする'));

  const dayBox = el('div', { class: 'days' });
  for (let i = 0; i < 7; i++) {
    const cb = el('input', { type: 'checkbox', id: `f-day-${i}`, value: String(i) });
    cb.checked = days.includes(i);
    cb.addEventListener('change', () => {
      const cur = new Set((draft?.['days'] as unknown as number[] | undefined) ?? s.settings.days);
      if (cb.checked) cur.add(i);
      else cur.delete(i);
      draft = { ...(draft ?? {}), days: [...cur] as unknown as string };
    });
    dayBox.append(el('label', {}, cb, DAY_NAMES[i] ?? ''));
  }
  out.push(
    el('div', { class: 'card' }, el('h2', {}, '販売開始スケジュール(日本時間)'),
      field('f-saleTime', '販売開始時刻', 'time', v('f-saleTime', s.settings.saleTime)),
      el('div', { class: 'note' }, '曜日'), dayBox,
      el('div', { class: 'err', id: 'days-err', style: 'color:#b91c1c;font-size:13px' }, fieldErrors['days'] ?? ''),
    ),
  );

  const check = (id: string, label: string, val: boolean) => {
    const cb = el('input', { type: 'checkbox', id });
    cb.checked = Boolean(d[id] ?? val);
    cb.addEventListener('change', () => (draft = { ...(draft ?? {}), [id]: cb.checked }));
    return el('label', { class: 'check' }, cb, label);
  };
  const test = el('button', { class: 'btn small sub', id: 'btn-sound-test' }, '通知音をテスト');
  test.addEventListener('click', () => void send({ t: 'testSound' }));
  out.push(
    el('div', { class: 'card' }, el('h2', {}, '通知'),
      check('f-notifyLead', '販売開始前に通知する', s.settings.notifyLead !== false),
      field('f-leadMinutes', '何分前に通知するか(0〜120)', 'number', v('f-leadMinutes', String(s.settings.leadMinutes ?? 5)), { min: '0', max: '120' }),
      check('f-notifyStock', '在庫を確認したときに通知する', s.settings.notifyStock !== false),
      check('f-soundEnabled', '通知音を鳴らす', s.settings.soundEnabled !== false),
      test,
    ),
  );

  const save = el('button', { class: 'btn', id: 'btn-save' }, '設定を保存');
  save.addEventListener('click', () => void saveAll(s));
  out.push(save);

  const exp = el('button', { class: 'btn small sub', id: 'btn-export-settings' }, '設定を書き出す');
  exp.addEventListener('click', async () => {
    const r = await send<string>({ t: 'exportSettings' });
    if (r.ok) download('stock-assist-settings.json', r.data, 'application/json');
  });
  const imp = el('input', { type: 'file', accept: 'application/json', id: 'f-import', style: 'display:none' });
  imp.addEventListener('change', async () => {
    const f = imp.files?.[0];
    if (!f) return;
    const r = await send({ t: 'importSettings', json: await f.text() });
    flash = r.ok ? { tone: 'ok', text: '設定を読み込みました' } : { tone: 'stop', text: r.message ?? '読み込めませんでした' };
    draft = null;
    await refresh();
  });
  const impBtn = el('button', { class: 'btn small sub', id: 'btn-import-settings' }, '設定を読み込む');
  impBtn.addEventListener('click', () => imp.click());
  const reset = el('button', { class: 'btn small sub', id: 'btn-reset' }, '初期設定に戻す');
  reset.addEventListener('click', async () => {
    if (!confirm('設定を初期状態に戻します。よろしいですか?(ログは残ります)')) return;
    await send({ t: 'resetAll' });
    draft = null;
    flash = { tone: 'ok', text: '初期設定に戻しました' };
    await refresh();
  });
  out.push(el('div', { class: 'card' }, el('h2', {}, '設定の管理'), exp, impBtn, imp, reset, el('p', { class: 'note', id: 'version' }, `バージョン ${s.version}`)));
  return out;
}

async function saveAll(s: AppState): Promise<void> {
  const g = (id: string, fb: string) => String(draft?.[id] ?? (document.getElementById(id) as HTMLInputElement | null)?.value ?? fb);
  const gc = (id: string) => (document.getElementById(id) as HTMLInputElement).checked;
  const maxRaw = g('f-maxPrice', '').trim();
  const url = g('f-url', '').trim();
  const product: Product | null =
    url === '' && g('f-name', '').trim() === ''
      ? null
      : {
          id: s.product?.id ?? 'p1',
          name: g('f-name', ''),
          url,
          quantity: Number(g('f-quantity', '1')),
          maxPrice: maxRaw === '' ? null : Number(maxRaw),
          enabled: gc('f-enabled'),
        };
  const days: number[] = [];
  for (let i = 0; i < 7; i++) if ((document.getElementById(`f-day-${i}`) as HTMLInputElement).checked) days.push(i);
  const settings: Settings = {
    saleTime: g('f-saleTime', '12:00'),
    days,
    leadMinutes: Number(g('f-leadMinutes', '5')),
    notifyLead: gc('f-notifyLead'),
    notifyStock: gc('f-notifyStock'),
    soundEnabled: gc('f-soundEnabled'),
  };
  fieldErrors = {};
  const a = await send({ t: 'saveProduct', product });
  const b = await send({ t: 'saveSettings', settings });
  if (!a.ok) fieldErrors = { ...fieldErrors, ...(a.errors ?? {}) };
  if (!b.ok) fieldErrors = { ...fieldErrors, ...(b.errors ?? {}) };
  if (a.ok && b.ok) {
    draft = null;
    flash = { tone: 'ok', text: '設定を保存しました' };
  } else {
    flash = { tone: 'stop', text: '入力内容を確認してください(赤字の項目)' };
  }
  await refresh();
}

// ---------------------------------------------------------------- タブ3: ログ
function renderLogs(): Node[] {
  const out: Node[] = [];
  const clear = el('button', { class: 'btn small sub', id: 'btn-clear-logs' }, 'ログを削除');
  clear.addEventListener('click', async () => {
    if (!confirm('ログをすべて削除します。よろしいですか?')) return;
    await send({ t: 'clearLogs' });
    await refresh();
  });
  const csv = el('button', { class: 'btn small sub', id: 'btn-export-csv' }, 'CSVで書き出す');
  csv.addEventListener('click', () => download('stock-assist-log.csv', toCSV(logs), 'text/csv'));
  const json = el('button', { class: 'btn small sub', id: 'btn-export-json' }, 'JSONで書き出す');
  json.addEventListener('click', () => download('stock-assist-log.json', toJSON(logs), 'application/json'));
  out.push(el('div', {}, clear, csv, json));
  out.push(el('p', { class: 'note' }, 'ログには、パスワード・カード情報・ログイン情報は記録されません(最新1000件まで)。'));

  if (logs.length === 0) {
    out.push(el('div', { class: 'empty', id: 'logs-empty' }, 'まだログはありません'));
    return out;
  }
  const table = el('table', { id: 'log-table' }, el('thead', {}, el('tr', {}, ...['時刻', '処理内容', '結果', '時間'].map((h) => el('th', {}, h)))));
  const body = el('tbody');
  for (const l of [...logs].reverse().slice(0, 200)) {
    body.append(
      el('tr', {},
        el('td', {}, `${l.date.slice(5)} ${l.time.slice(0, 8)}`),
        el('td', {}, l.event),
        el('td', {}, l.error ? `${l.state}: ${l.error}` : l.state),
        el('td', {}, l.durationMs === undefined ? '' : `${l.durationMs}ms`),
      ),
    );
  }
  table.append(body);
  out.push(table);
  return out;
}

// ---------------------------------------------------------------- 起動
chrome.storage.onChanged.addListener((_c, area) => {
  if (area === 'local') void refresh();
});

function manageTimer(): void {
  // パネルが見えているときだけ1秒ごとに更新する(待機中のCPU負荷を抑える)
  if (countdownTimer) clearInterval(countdownTimer);
  countdownTimer = null;
  if (document.visibilityState === 'visible') countdownTimer = setInterval(updateCountdown, 1000);
}
document.addEventListener('visibilitychange', manageTimer);
manageTimer();
void refresh();
