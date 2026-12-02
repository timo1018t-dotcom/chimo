import { attr, boot, mount, yen } from './common';
import { getCart, getConfig } from './state';

const cfg = getConfig();
const cart = getCart();
const total = cart.qty * cfg.price + (cart.other ? 1500 : 0);
mount(`
  <h1>お支払い(模擬)</h1>
  <div class="card">
    <p class="price">お支払い金額 <span ${attr('total')}="${total}">${yen(total)}</span></p>
    <p>これは模擬の決済画面です。実際の決済は行われません。</p>
    <p><small>決済の確定は、ご自身の操作で行います。Stock Assist は決済ボタンを押しません。</small></p>
    <a class="btn" id="pay" href="complete.html">模擬決済を確定する</a>
  </div>`);
boot();
