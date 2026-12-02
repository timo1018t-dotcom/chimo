/** オフスクリーン文書: 通知音の再生専用。WebAudio でビープ音を生成する(音声ファイルは同梱しない)。 */
function beep(): void {
  const ctx = new AudioContext();
  const notes = [880, 1175, 1568];
  const start = ctx.currentTime;
  notes.forEach((freq, i) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, start + i * 0.18);
    gain.gain.exponentialRampToValueAtTime(0.25, start + i * 0.18 + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + i * 0.18 + 0.16);
    osc.connect(gain).connect(ctx.destination);
    osc.start(start + i * 0.18);
    osc.stop(start + i * 0.18 + 0.17);
  });
  setTimeout(() => void ctx.close(), 1200);
}

chrome.runtime.onMessage.addListener((msg: { t?: string }) => {
  if (msg.t === 'offscreen:beep') beep();
  return false;
});
