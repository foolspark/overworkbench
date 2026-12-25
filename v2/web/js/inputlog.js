// inputlog.js — 終端輸入事件紀錄（#51 用來查 iOS 掉字）：只有網址帶 ?inputlog=1 才開，否則什麼都不做。
// 螢幕鍵盤的事件順序只能在真機上看，這裡把 textarea 的事件與 onData 列在畫面上方，截圖回報用。
// 以前 localStorage 'cc2.inputlog'='1' 也會開、而且會一直留著擋住畫面右上角的按鈕：現在不理它，載入時順手清掉。
try { localStorage.removeItem('cc2.inputlog'); } catch {}
const on = (() => {
  try { return new URLSearchParams(location.search).has('inputlog'); } catch { return false; }
})();

// 預設收成右上角一顆小鈕；點它展開／收合，展開時可「關閉紀錄」＝這一頁先移除（網址還帶著參數的話重新整理會再出現）。
// 紀錄區本身 pointer-events: none，展開時點下面的終端也照常。
let box = null, log = null, btn = null, open = false, n = 0;
const lines = [];
const css = (el, o) => Object.assign(el.style, o);
const render = () => {
  btn.textContent = open ? '收合紀錄' : `輸入紀錄 ${n}`;
  log.hidden = !open; box.querySelector('[data-off]').hidden = !open;
  if (open) log.textContent = lines.join('\n');
};
const show = (s) => {
  if (!box) {
    box = document.createElement('div');
    css(box, { position: 'fixed', right: '0', top: '0', zIndex: '99999', display: 'flex', flexDirection: 'column', alignItems: 'flex-end', maxWidth: '100vw', pointerEvents: 'none' });
    const bar = document.createElement('div'); css(bar, { display: 'flex', gap: '4px', pointerEvents: 'auto' });
    const mk = (t) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = t; css(b, { font: '12px/1 sans-serif', padding: '6px 8px', background: 'rgba(0,0,0,.75)', color: '#9f9', border: '1px solid #9f9', borderRadius: '4px' }); return b; };
    const off = mk('關閉紀錄'); off.dataset.off = '';
    off.addEventListener('click', () => { box.remove(); box = null; stopped = true; });
    btn = mk('');
    btn.addEventListener('click', () => { open = !open; render(); });
    // 不搶焦點：點按鈕時終端不失焦、螢幕鍵盤不收起
    for (const b of [off, btn]) b.addEventListener('mousedown', (e) => e.preventDefault());
    bar.append(off, btn);
    log = document.createElement('pre');
    css(log, { margin: '0', padding: '4px 6px', maxHeight: '40vh', width: '100vw', boxSizing: 'border-box', overflow: 'auto',
      font: '11px/1.35 monospace', background: 'rgba(0,0,0,.82)', color: '#9f9', whiteSpace: 'pre-wrap' });
    box.append(bar, log);
    document.body.append(box);
  }
  lines.push(s); if (lines.length > 40) lines.shift(); n++;
  render();
};
let stopped = false;
const t0 = performance.now();
const ms = () => String(Math.round(performance.now() - t0)).padStart(6);
const q = (v) => JSON.stringify(v ?? null);
const emit = (s) => { if (!stopped) show(s); };

export function logTermInput(term) {
  if (!on) return;
  const ta = term.textarea;
  const k = (e) => emit(`${ms()} ${e.type} key=${q(e.key)} code=${q(e.code)} keyCode=${e.keyCode} charCode=${e.charCode} comp=${e.isComposing}`);
  for (const t of ['keydown', 'keypress', 'keyup']) ta.addEventListener(t, k, true);
  for (const t of ['beforeinput', 'input']) ta.addEventListener(t, (e) => emit(`${ms()} ${t} type=${q(e.inputType)} data=${q(e.data)} comp=${e.isComposing}`), true);
  for (const t of ['compositionstart', 'compositionupdate', 'compositionend']) ta.addEventListener(t, (e) => emit(`${ms()} ${t} data=${q(e.data)}`), true);
  term.onData((d) => emit(`${ms()} onData ${q(d)}`));
  emit(`inputlog on  ${navigator.userAgent}`);
}
