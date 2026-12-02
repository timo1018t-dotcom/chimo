import { $, boot, mount } from './common';
import { getConfig, getQueueStart, setQueueStart } from './state';

const cfg = getConfig();
const start = getQueueStart() ?? Date.now();
setQueueStart(start);
mount(`
  <h1>ただいま順番待ちです</h1>
  <div class="card">
    <p>混み合っています。このままお待ちください(模擬の順番待ち)。</p>
    <p class="price"><span id="left">${cfg.queueSec}</span> 秒</p>
  </div>`);
boot();

const tick = () => {
  const left = Math.max(0, cfg.queueSec - (Date.now() - start) / 1000);
  $('#left').textContent = String(Math.ceil(left));
  if (left <= 0) {
    setQueueStart(null);
    location.assign('payment.html');
  }
};
tick();
setInterval(tick, 250);
