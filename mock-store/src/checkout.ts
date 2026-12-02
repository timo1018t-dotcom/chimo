import { attr, boot, mount, yen } from './common';
import { getCart, getConfig, getQueueStart, isLoggedIn, setQueueStart } from './state';

const cfg = getConfig();
const cart = getCart();
if (cfg.accessRestricted) location.replace('blocked.html');
else if (cfg.serverError) location.replace('error.html');
else if (cfg.authRequired && !isLoggedIn()) location.replace('login.html?next=checkout.html');
else if (cart.qty < 1) location.replace('cart.html');
else {
  const total = cart.qty * cfg.price + (cart.other ? 1500 : 0);
  mount(`
    <h1>チェックアウト</h1>
    <div class="card">
      <p>ご注文内容: 限定ぬいぐるみ「ステラ」(模擬商品) × ${cart.qty}</p>
      <p class="price">合計 <span ${attr('total')}="${total}">${yen(total)}</span></p>
      <p><small>配送先・お支払い情報の入力欄は、この模擬サイトにはありません(Stock Assist は入力もしません)。</small></p>
    </div>`);
  boot();
  // 模擬サイトが一定時間後に次の画面へ進める(順番待ちがあれば順番待ちへ)
  setTimeout(() => {
    if (cfg.queueSec > 0) {
      if (getQueueStart() === null) setQueueStart(Date.now());
      location.assign('queue.html');
    } else {
      location.assign('payment.html');
    }
  }, cfg.checkoutDwellMs);
}
