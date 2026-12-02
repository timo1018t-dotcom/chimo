import { mount } from './common';
import { setCart } from './state';

setCart({ qty: 0, other: false });
mount(`
  <h1>模擬決済が完了しました</h1>
  <div class="card"><p>デモ用の画面です。実際の決済・注文は発生していません。</p>
  <a class="btn" href="index.html">商品一覧へ戻る</a></div>`);
