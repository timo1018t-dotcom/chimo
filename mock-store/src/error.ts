import { boot, mount } from './common';

mount(`
  <h1>503 Service Unavailable</h1>
  <div class="card"><p>ただいまアクセスが集中しています(模擬のサーバーエラー)。</p>
  <a class="btn sub" href="index.html">トップへ戻る</a></div>`);
boot();
