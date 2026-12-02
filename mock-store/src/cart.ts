import { attr, boot, mount, yen } from './common';
import { getCart, getConfig } from './state';

const cfg = getConfig();
if (cfg.accessRestricted) location.replace('blocked.html');
else if (cfg.serverError) location.replace('error.html');
else {
  const cart = getCart();
  const total = cart.qty * cfg.price + (cart.other ? 1500 : 0);
  mount(`
    <h1>カート</h1>
    <div class="card">
      <p>限定ぬいぐるみ「ステラ」(模擬商品) × <span ${attr('cart-qty')}="${cart.qty}">${cart.qty}</span></p>
      ${cart.other ? `<p ${attr('cart-other')}="1">通常販売マグカップ(模擬商品) × 1</p>` : ''}
      <p class="price">合計 <span ${attr('total')}="${total}">${yen(total)}</span></p>
      <a class="btn" href="checkout.html">レジに進む</a>
    </div>`);
  boot();
}
