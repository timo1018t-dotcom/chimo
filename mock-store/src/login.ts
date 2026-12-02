import { $, boot, mount } from './common';
import { setLoggedIn } from './state';

mount(`
  <h1>ログイン(模擬)</h1>
  <div class="card">
    <p>認証画面の再現です。Stock Assist はここで停止し、入力は一切行いません。</p>
    <p><label class="row">メールアドレス <input type="text" autocomplete="off" /></label></p>
    <p><label class="row">パスワード <input type="password" autocomplete="off" /></label></p>
    <button id="login">ログインしたことにする(デモ)</button>
  </div>`);
boot();
$('#login').addEventListener('click', () => {
  setLoggedIn(true);
  const next = new URLSearchParams(location.search).get('next');
  location.assign(next && /^[a-z]+\.html$/.test(next) ? next : 'index.html');
});
