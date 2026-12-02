import { $, attr, boot, esc, mount, sleep, yen } from './common';
import { getCart, getConfig, PRODUCTS, setCart, stockAt, type ProductId } from './state';

const params = new URLSearchParams(location.search);
const id = (params.get('id') ?? 'limited-01') as ProductId;
const meta = PRODUCTS[id] ?? PRODUCTS['limited-01'];

function currentStock() {
  const cfg = getConfig();
  return meta.limited ? stockAt(cfg, Date.now()) : 'in';
}

function render(restockedAt?: number) {
  const cfg = getConfig();
  const stock = currentStock();
  const price = meta.limited ? cfg.price : 1500;
  const label = stock === 'in' ? '在庫あり' : stock === 'out' ? '在庫なし' : '販売終了';
  mount(`
    <div class="card" ${attr('product')}="${esc(id)}" ${attr('stock')}="${stock}" ${attr('price')}="${price}" ${attr('max-per-order')}="${cfg.perOrderLimit}">
      <h1 ${attr('title')}>${esc(meta.title)}</h1>
      <p class="price">${yen(price)} <small>(税込)</small></p>
      <p><span class="badge ${stock}">${label}</span> <small>お一人様${cfg.perOrderLimit}点まで</small></p>
      <p>数量: <input type="number" min="1" max="99" value="1" ${attr('qty')} style="width:80px" /></p>
      <button ${attr('add-to-cart')} ${stock === 'in' ? '' : 'disabled'}>カートに追加</button>
      <p class="msg" id="msg" role="alert"></p>
    </div>`);
  if (restockedAt !== undefined) document.body.setAttribute('data-sa-restocked-at', String(restockedAt));
  const btn = $<HTMLButtonElement>(`[${attr('add-to-cart')}]`);
  btn.addEventListener('click', onAdd);
}

async function onAdd() {
  const cfg = getConfig();
  const msg = $('#msg');
  msg.textContent = '';
  await sleep(cfg.latencyMs);
  if (cfg.serverError) return location.assign('error.html');
  if (cfg.accessRestricted) return location.assign('blocked.html');
  if (currentStock() !== 'in') {
    msg.textContent = '在庫がありません';
    return;
  }
  const qty = Number($<HTMLInputElement>(`[${attr('qty')}]`).value) || 1;
  const cart = getCart();
  if (cart.qty + qty > cfg.perOrderLimit) {
    msg.textContent = `お一人様${cfg.perOrderLimit}点までです`;
    return;
  }
  setCart({ qty: cart.qty + qty, other: cart.other || cfg.injectOtherItem });
  const badge = document.querySelector(`[${attr('cart-count')}]`);
  if (badge) {
    badge.setAttribute(attr('cart-count'), String(cart.qty + qty));
    badge.textContent = String(cart.qty + qty);
  }
}

/** 在庫が「なし → あり」に変わった瞬間を、模擬サイト自身が記録して画面を更新する */
function flipToInStock() {
  const root = document.querySelector(`[${attr('product')}]`);
  const badge = document.querySelector('.badge');
  const btn = document.querySelector<HTMLButtonElement>(`[${attr('add-to-cart')}]`);
  if (!root || !badge || !btn || root.getAttribute(attr('stock')) === 'in') return;
  const t0 = Date.now();
  // T0 を先に書き、その直後に在庫表示を更新する(同じタスク内なので拡張機能は両方を同時に観測する)
  document.body.setAttribute('data-sa-restocked-at', String(t0));
  root.setAttribute(attr('stock'), 'in');
  badge.className = 'badge in';
  badge.textContent = '在庫あり';
  btn.disabled = false;
}

function armTimer() {
  const cfg = getConfig();
  if (!meta.limited || cfg.restockAt === null) return;
  const delay = cfg.restockAt - Date.now();
  if (delay > 0 && !cfg.ended) setTimeout(() => currentStock() === 'in' && flipToInStock(), delay);
}

const early = getConfig();
if (early.accessRestricted) {
  location.replace('blocked.html');
} else if (early.serverError) {
  location.replace('error.html');
} else {
  const cfg = getConfig();
  // すでに復活後にページを開いた場合は、復活時刻をそのまま記録として残す
  const restocked = meta.limited && cfg.restockAt !== null && Date.now() >= cfg.restockAt ? cfg.restockAt : undefined;
  render(restocked);
  armTimer();
  // 別タブの模擬サイト設定の変更に追従する
  window.addEventListener('storage', (e) => {
    if (e.key === 'mock:config') {
      const root = document.querySelector(`[${attr('product')}]`);
      const was = root?.getAttribute(attr('stock'));
      const nowStock = currentStock();
      if (was === 'in' && nowStock !== 'in') render();
      else if (was !== 'in' && nowStock === 'in') flipToInStock();
      armTimer();
    }
  });
  boot();
}
