import { boot, mount, yen } from './common';
import { getConfig, PRODUCTS, stockAt } from './state';

const cfg = getConfig();
const items = Object.entries(PRODUCTS).map(([id, p]) => {
  const stock = p.limited ? stockAt(cfg, Date.now()) : 'in';
  const price = p.limited ? cfg.price : 1500;
  const label = stock === 'in' ? '在庫あり' : stock === 'out' ? '在庫なし' : '販売終了';
  return `<div class="card"><h1 style="font-size:18px">${p.title}</h1>
    <p class="price">${yen(price)}</p><p><span class="badge ${stock}">${label}</span></p>
    <a class="btn" href="product.html?id=${id}">商品を見る</a></div>`;
});
mount(`<h1>商品一覧</h1>${items.join('')}`);
boot();
