import { $, mount } from './common';
import { DEFAULT_CONFIG, getConfig, resetAll, setCart, setConfig, type MockConfig } from './state';

const cfg = getConfig();
const secondsUntil = cfg.restockAt ? Math.max(0, Math.round((cfg.restockAt - Date.now()) / 1000)) : '';

mount(`
  <h1>模擬サイト設定</h1>
  <div class="card">
    <p><small>デモや動作確認のため、模擬ECサイトの状態を変更できます。</small></p>
    <label class="row">在庫が復活するまでの秒数 <input id="restockIn" type="number" min="0" value="${secondsUntil}" placeholder="空欄=復活しない" /></label>
    <label class="row">在庫数量 <input id="qty" type="number" min="0" value="${cfg.qty}" /></label>
    <label class="row">商品価格(円) <input id="price" type="number" min="1" value="${cfg.price}" /></label>
    <label class="row">1注文あたりの購入上限 <input id="perOrderLimit" type="number" min="1" value="${cfg.perOrderLimit}" /></label>
    <label class="row">順番待ちの秒数(0=なし) <input id="queueSec" type="number" min="0" value="${cfg.queueSec}" /></label>
    <label class="row">応答の遅延(ms) <input id="latencyMs" type="number" min="0" value="${cfg.latencyMs}" /></label>
    <label class="row">販売終了 <input id="ended" type="checkbox" ${cfg.ended ? 'checked' : ''} /></label>
    <label class="row">サーバーエラー <input id="serverError" type="checkbox" ${cfg.serverError ? 'checked' : ''} /></label>
    <label class="row">認証(ログイン)画面を出す <input id="authRequired" type="checkbox" ${cfg.authRequired ? 'checked' : ''} /></label>
    <label class="row">アクセス制限・CAPTCHA <input id="accessRestricted" type="checkbox" ${cfg.accessRestricted ? 'checked' : ''} /></label>
    <label class="row">商品ページの構造を変える <input id="structureChanged" type="checkbox" ${cfg.structureChanged ? 'checked' : ''} /></label>
    <label class="row">カートに別商品を混入させる <input id="injectOtherItem" type="checkbox" ${cfg.injectOtherItem ? 'checked' : ''} /></label>
    <p><button id="save">保存</button> <button id="reset" class="sub">初期化(カート・ログインも)</button></p>
    <p class="msg" id="saved" style="color:var(--ok)"></p>
  </div>`);

const num = (id: string) => Number($<HTMLInputElement>(`#${id}`).value);
const chk = (id: string) => $<HTMLInputElement>(`#${id}`).checked;

$('#save').addEventListener('click', () => {
  const sec = $<HTMLInputElement>('#restockIn').value;
  const patch: Partial<MockConfig> = {
    restockAt: sec === '' ? null : Date.now() + Number(sec) * 1000,
    qty: num('qty'),
    price: num('price'),
    perOrderLimit: num('perOrderLimit'),
    queueSec: num('queueSec'),
    latencyMs: num('latencyMs'),
    ended: chk('ended'),
    serverError: chk('serverError'),
    authRequired: chk('authRequired'),
    accessRestricted: chk('accessRestricted'),
    structureChanged: chk('structureChanged'),
    injectOtherItem: chk('injectOtherItem'),
  };
  setConfig(patch);
  setCart({ qty: 0, other: false });
  $('#saved').textContent = '保存しました';
});
$('#reset').addEventListener('click', () => {
  resetAll(DEFAULT_CONFIG);
  location.reload();
});
