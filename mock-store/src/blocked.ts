import { boot, mount } from './common';

mount(`
  <h1>アクセスを確認しています</h1>
  <div class="card"><p>人間による操作かどうかの確認(模擬のCAPTCHA / アクセス制限)です。</p>
  <p><small>Stock Assist はこの確認を回避せず、停止してお知らせします。</small></p>
  <a class="btn sub" href="index.html">トップへ戻る</a></div>`);
boot();
