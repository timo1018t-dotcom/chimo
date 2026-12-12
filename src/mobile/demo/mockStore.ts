import { DEMO_HOST, MOCK_PATH_PREFIX } from '../../adapters/mock';

/**
 * アプリ内デモ用の模擬ストア。実在のサイトにも決済サービスにも接続しない。
 * iframe の中に仮想のページを描画し、購入アシストの処理(Controller)がそのページを読み取る。
 * 外部サーバー・PC・別サイトは不要で、iPhone だけでデモできる。
 */
export interface MockCfg {
  /** デモ開始から何ms後に在庫が復活するか。null なら復活しない */
  restockInMs: number | null;
  qty: number;
  price: number;
  perOrderLimit: number;
  /** 順番待ちの長さ(ms)。0 で順番待ちなし */
  queueMs: number;
  checkoutDwellMs: number;
  latencyMs: number;
  serverError: boolean;
  authRequired: boolean;
  accessRestricted: boolean;
  ended: boolean;
  structureChanged: boolean;
  injectOther: boolean;
}

export const BASE_CFG: MockCfg = {
  restockInMs: 8000,
  qty: 5,
  price: 3300,
  perOrderLimit: 2,
  queueMs: 3000,
  checkoutDwellMs: 150,
  latencyMs: 0,
  serverError: false,
  authRequired: false,
  accessRestricted: false,
  ended: false,
  structureChanged: false,
  injectOther: false,
};

export const PRODUCT_ID = 'limited-01';
export const PRODUCT_TITLE = '限定ぬいぐるみ「ステラ」(模擬商品)';
export const base = `https://${DEMO_HOST}${MOCK_PATH_PREFIX}`;
export const productUrl = `${base}product.html?id=${PRODUCT_ID}`;

type Stock = 'in' | 'out' | 'ended';

const CSS = `
*{box-sizing:border-box;font-family:-apple-system,"Hiragino Sans","Yu Gothic UI",sans-serif}
body{margin:0;color:#1f2937;background:#fff;font-size:15px}
.banner{background:#f3e8ff;color:#5b21b6;padding:6px 10px;font-size:12px;text-align:center}
header{display:flex;justify-content:space-between;padding:10px 14px;border-bottom:1px solid #e5e7eb;font-weight:700;color:#7c3aed}
main{padding:14px}
h1{font-size:18px;margin:0 0 10px}
.card{border:1px solid #e5e7eb;border-radius:12px;padding:14px;margin-bottom:12px}
.price{font-size:22px;font-weight:800}
.badge{display:inline-block;padding:3px 10px;border-radius:999px;font-weight:700;font-size:13px}
.in{background:#dcfce7;color:#15803d}.out{background:#fee2e2;color:#b91c1c}.ended{background:#e5e7eb;color:#4b5563}
button,.btn{font:inherit;padding:12px 18px;border:0;border-radius:10px;background:#7c3aed;color:#fff;display:inline-block;text-decoration:none}
button:disabled{background:#d1d5db}
input{font:inherit;padding:8px;border:1px solid #d1d5db;border-radius:8px;width:80px}
input.pw{width:100%;margin:4px 0 10px}
.msg{color:#b91c1c;min-height:1.3em;margin:8px 0 0}
`;

export interface MockEngineDeps {
  doc: Document;
  frame: HTMLIFrameElement;
  cfg: MockCfg;
  now?: () => number;
  /** ページが切り替わったとき(新しい Controller を付け直すために使う) */
  onPage?: () => void;
}

export class MockStoreEngine {
  currentUrl = productUrl;
  readonly restockAt: number | null;
  private cart = { qty: 0, other: false };
  private loggedIn = false;
  private queueStart: number | null = null;
  private timers: ReturnType<typeof setTimeout>[] = [];
  private intervals: ReturnType<typeof setInterval>[] = [];
  private destroyed = false;
  private readonly now: () => number;

  constructor(private d: MockEngineDeps) {
    this.now = d.now ?? (() => Date.now());
    this.restockAt = d.cfg.restockInMs === null ? null : this.now() + d.cfg.restockInMs;
  }

  get document(): Document {
    const doc = this.d.frame.contentDocument;
    if (!doc) throw new Error('demo frame is not ready');
    return doc;
  }

  destroy(): void {
    this.destroyed = true;
    this.clearTimers();
  }

  private clearTimers() {
    for (const t of this.timers) clearTimeout(t);
    for (const i of this.intervals) clearInterval(i);
    this.timers = [];
    this.intervals = [];
  }

  private stockNow(): Stock {
    const c = this.d.cfg;
    if (c.ended) return 'ended';
    if (c.qty <= 0) return 'out';
    if (this.restockAt !== null && this.now() < this.restockAt) return 'out';
    return this.restockAt === null ? 'out' : 'in';
  }

  private attr(name: string) {
    return this.d.cfg.structureChanged ? `data-x-${name}` : `data-sa-${name}`;
  }

  /** 仮想URLへ移動する(実際のネットワークアクセスはしない) */
  go(url: string): void {
    if (this.destroyed) return;
    const u = new URL(url);
    if (u.hostname !== DEMO_HOST) return; // 仮想ストア以外へは移動しない
    this.clearTimers();
    this.currentUrl = u.toString();
    const page = (u.pathname.split('/').pop() ?? 'product.html').replace('.html', '');
    this.render(page);
    this.d.onPage?.();
  }

  private write(page: string, body: string) {
    const cart = this.cart;
    const html = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${CSS}</style></head>
<body data-page="${page}"><div class="banner">練習用の模擬ストアです。実在のお店ではなく、決済も行われません。</div>
<header><span>模擬ストア</span><span>カート <span ${this.attr('cart-count')}="${cart.qty}">${cart.qty}</span></span></header><main>${body}</main></body></html>`;
    const doc = this.d.frame.contentDocument!;
    doc.open();
    doc.write(html);
    doc.close();
  }

  private link(doc: Document, sel: string, href: string) {
    doc.querySelector(sel)?.addEventListener('click', (e) => {
      e.preventDefault();
      this.go(`${base}${href}`);
    });
  }

  private render(page: string): void {
    const c = this.d.cfg;
    // どのページでもアクセス制限は優先して表示する
    if (c.accessRestricted && page !== 'blocked' && page !== 'index') return this.render('blocked');
    switch (page) {
      case 'product':
        return this.product();
      case 'cart':
        return this.cartPage();
      case 'checkout':
        return this.checkout();
      case 'queue':
        return this.queue();
      case 'payment':
        return this.payment();
      case 'complete':
        this.cart = { qty: 0, other: false };
        this.write('complete', `<h1>模擬決済が完了しました</h1><div class="card"><p>デモ用の画面です。実際の決済・注文は発生していません。</p></div>`);
        return;
      case 'login':
        return this.login();
      case 'error':
        this.write('error', `<h1>503 Service Unavailable</h1><div class="card"><p>ただいまアクセスが集中しています(模擬のサーバーエラー)。</p></div>`);
        return;
      case 'blocked':
        this.write('blocked', `<h1>アクセスを確認しています</h1><div class="card"><p>人間による操作かどうかの確認(模擬のCAPTCHA / アクセス制限)です。</p><p>Stock Assist はこの確認を回避せず、停止してお知らせします。</p></div>`);
        return;
      default:
        return this.product();
    }
  }

  private product() {
    const c = this.d.cfg;
    const stock = this.stockNow();
    const label = stock === 'in' ? '在庫あり' : stock === 'out' ? '在庫なし' : '販売終了';
    const a = (n: string) => this.attr(n);
    this.write(
      'product',
      `<div class="card" ${a('product')}="${PRODUCT_ID}" ${a('stock')}="${stock}" ${a('price')}="${c.price}" ${a('max-per-order')}="${c.perOrderLimit}">
        <h1 ${a('title')}>${PRODUCT_TITLE}</h1>
        <p class="price">¥${c.price.toLocaleString('ja-JP')} <small>(税込)</small></p>
        <p><span class="badge ${stock}">${label}</span> <small>お一人様${c.perOrderLimit}点まで</small></p>
        <p>数量 <input type="number" min="1" max="99" value="1" ${a('qty')}></p>
        <button ${a('add-to-cart')} ${stock === 'in' ? '' : 'disabled'}>カートに追加</button>
        <p class="msg" role="alert"></p></div>`,
    );
    const doc = this.document;
    // すでに復活後にページを開いた場合は、復活時刻を記録として残す
    if (this.restockAt !== null && stock === 'in') doc.body.setAttribute('data-sa-restocked-at', String(this.restockAt));
    doc.querySelector(`[${a('add-to-cart')}]`)?.addEventListener('click', () => void this.onAdd());
    if (this.restockAt !== null && stock === 'out') {
      const delay = Math.max(0, this.restockAt - this.now());
      this.timers.push(setTimeout(() => this.flip(), delay));
    }
  }

  /** 在庫が「なし→あり」に変わった瞬間(T0)を模擬サイト自身が記録して画面を更新する */
  private flip() {
    if (this.destroyed || this.stockNow() !== 'in') return;
    const doc = this.d.frame.contentDocument;
    const root = doc?.querySelector(`[${this.attr('product')}]`);
    const badge = doc?.querySelector('.badge');
    const btn = doc?.querySelector<HTMLButtonElement>(`[${this.attr('add-to-cart')}]`);
    if (!doc || !root || !badge || !btn || root.getAttribute(this.attr('stock')) === 'in') return;
    doc.body.setAttribute('data-sa-restocked-at', String(this.now())); // T0
    root.setAttribute(this.attr('stock'), 'in');
    badge.className = 'badge in';
    badge.textContent = '在庫あり';
    btn.disabled = false;
  }

  private async onAdd() {
    const c = this.d.cfg;
    const doc = this.document;
    const msg = doc.querySelector('.msg');
    if (c.latencyMs > 0) await new Promise((r) => setTimeout(r, c.latencyMs));
    if (this.destroyed) return;
    if (c.serverError) return this.go(`${base}error.html`);
    if (this.stockNow() !== 'in') {
      if (msg) msg.textContent = '在庫がありません';
      return;
    }
    const q = Number(doc.querySelector<HTMLInputElement>(`[${this.attr('qty')}]`)?.value) || 1;
    if (this.cart.qty + q > c.perOrderLimit) {
      if (msg) msg.textContent = `お一人様${c.perOrderLimit}点までです`;
      return;
    }
    this.cart = { qty: this.cart.qty + q, other: this.cart.other || c.injectOther };
    const badge = doc.querySelector(`[${this.attr('cart-count')}]`);
    if (badge) {
      badge.setAttribute(this.attr('cart-count'), String(this.cart.qty));
      badge.textContent = String(this.cart.qty);
    }
  }

  private total() {
    return this.cart.qty * this.d.cfg.price + (this.cart.other ? 1500 : 0);
  }

  private cartPage() {
    const a = (n: string) => this.attr(n);
    this.write(
      'cart',
      `<h1>カート</h1><div class="card"><p>${PRODUCT_TITLE} × <span ${a('cart-qty')}="${this.cart.qty}">${this.cart.qty}</span></p>
      ${this.cart.other ? `<p ${a('cart-other')}="1">通常販売マグカップ(模擬商品) × 1</p>` : ''}
      <p class="price">合計 <span ${a('total')}="${this.total()}">¥${this.total().toLocaleString('ja-JP')}</span></p>
      <a class="btn" id="to-checkout" href="#">レジに進む</a></div>`,
    );
    this.link(this.document, '#to-checkout', 'checkout.html');
  }

  private checkout(): void {
    const c = this.d.cfg;
    if (c.serverError) return this.render('error');
    if (c.authRequired && !this.loggedIn) return this.render('login');
    if (this.cart.qty < 1) return this.render('cart');
    this.write(
      'checkout',
      `<h1>チェックアウト</h1><div class="card"><p>ご注文内容: ${PRODUCT_TITLE} × ${this.cart.qty}</p>
      <p class="price">合計 <span ${this.attr('total')}="${this.total()}">¥${this.total().toLocaleString('ja-JP')}</span></p>
      <p><small>配送先・お支払い情報の入力欄はこの模擬ストアにはありません(Stock Assist も入力しません)。</small></p></div>`,
    );
    this.timers.push(
      setTimeout(() => {
        if (c.queueMs > 0) {
          if (this.queueStart === null) this.queueStart = this.now();
          this.go(`${base}queue.html`);
        } else this.go(`${base}payment.html`);
      }, c.checkoutDwellMs),
    );
  }

  private queue() {
    const c = this.d.cfg;
    if (this.queueStart === null) this.queueStart = this.now();
    this.write('queue', `<h1>ただいま順番待ちです</h1><div class="card"><p>混み合っています。このままお待ちください(模擬の順番待ち)。</p><p class="price"><span id="left"></span> 秒</p></div>`);
    const doc = this.document;
    const tick = () => {
      const left = Math.max(0, c.queueMs - (this.now() - (this.queueStart ?? this.now())));
      const el = this.d.frame.contentDocument?.getElementById('left');
      if (el) el.textContent = String(Math.ceil(left / 1000));
      if (left <= 0) {
        this.queueStart = null;
        this.go(`${base}payment.html`);
      }
    };
    tick();
    void doc;
    this.intervals.push(setInterval(tick, 250));
  }

  private payment() {
    this.write(
      'payment',
      `<h1>お支払い(模擬)</h1><div class="card"><p class="price">お支払い金額 <span ${this.attr('total')}="${this.total()}">¥${this.total().toLocaleString('ja-JP')}</span></p>
      <p>これは模擬の決済画面です。実際の決済は行われません。</p><p><small>決済の確定は、ご自身の操作で行います。Stock Assist は決済ボタンを押しません。</small></p>
      <a class="btn" id="pay" href="#">模擬決済を確定する</a></div>`,
    );
    this.link(this.document, '#pay', 'complete.html');
  }

  private login() {
    this.write(
      'login',
      `<h1>ログイン(模擬)</h1><div class="card"><p>認証画面の再現です。Stock Assist はここで停止し、入力は一切行いません。</p>
      <input class="pw" type="text" autocomplete="off" placeholder="メールアドレス"><input class="pw" type="password" autocomplete="off" placeholder="パスワード">
      <button id="login">ログインしたことにする(デモ)</button></div>`,
    );
    this.document.querySelector('#login')?.addEventListener('click', () => {
      this.loggedIn = true;
      this.go(`${base}checkout.html`);
    });
  }
}
