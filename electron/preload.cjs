// preload：Electron 32 起 File.path 已移除，拖入檔案／資料夾的真實路徑只能經 webUtils 取得。
// sandbox 下的 preload 只能是 CommonJS（package.json 是 ESM，所以用 .cjs）。
const { contextBridge, webUtils, ipcRenderer, webFrame } = require('electron');

// 切換電腦在 App 內的遠端畫面（main.js 的 showPeer）也掛這支 preload，帶 --cc-remote-view（＝remote-nav.js 的 REMOTE_VIEW_ARG；
// sandbox 的 preload 不能 require 本地檔，只能寫死）：只做下面的標題列，不提供 ccNative（另一台電腦的頁面拿本機路徑沒有用）。
// contextIsolation 下頁面碰不到 ipcRenderer，只送得出這支 preload 量好的頂列高度與顏色（main.js 會夾範圍、驗色碼）。
const remoteView = Array.isArray(process.argv) && process.argv.includes('--cc-remote-view');
if (!remoteView) {
  contextBridge.exposeInMainWorld('ccNative', {
    pathForFile: (file) => { try { return webUtils.getPathForFile(file) || ''; } catch { return ''; } },
  });
} else {
  // 切換電腦選單標「本機」用：人坐在前面的這台的 Tailscale DNS 名稱（main.js 帶 --cc-local-host=，本來就在對方的電腦清單裡）
  const arg = process.argv.find((a) => typeof a === 'string' && a.startsWith('--cc-local-host='));
  const dnsName = arg ? arg.slice('--cc-local-host='.length) : '';
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(dnsName)) contextBridge.exposeInMainWorld('ccLocal', { dnsName });
  // 對方的配對頁、錯誤頁（沒有工作台的 #top）沒有切換電腦可按；Windows 的選單列又藏著，「檢視 → 回到這台電腦」等於找不到，
  // 使用者只剩關視窗（連本機進行中的對話一起關）。這裡自己補一顆鈕：由本機這支 preload 畫，不靠對方升級；
  // 只用 DOM／CSSOM（配對頁的 CSP 擋 style 屬性字串，不擋 element.style），點了只送 cc:peer-home，主行程認得是遠端畫面才切回本機
  window.addEventListener('DOMContentLoaded', () => {
    if (document.getElementById('top') || !document.body) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg'); // Lucide arrow-left
    for (const [k, v] of Object.entries({ width: '16', height: '16', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) svg.setAttribute(k, v);
    for (const d of ['m12 19-7-7 7-7', 'M19 12H5']) { const pa = document.createElementNS(NS, 'path'); pa.setAttribute('d', d); svg.appendChild(pa); }
    btn.append(svg, document.createTextNode('回到這台電腦'));
    Object.assign(btn.style, {
      position: 'fixed', left: '16px', top: process.platform === 'darwin' ? '40px' : '12px', zIndex: '2147483647',
      display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '6px 12px', margin: '0',
      font: '13px system-ui, -apple-system, "Segoe UI", "Microsoft JhengHei", sans-serif', lineHeight: '1.4',
      color: '#c0caf5', background: '#24283b', border: '1px solid #3b4261', borderRadius: '6px', cursor: 'pointer',
      WebkitAppRegion: 'no-drag',
    });
    btn.addEventListener('mouseenter', () => { btn.style.background = '#2f3549'; });
    btn.addEventListener('mouseleave', () => { btn.style.background = '#24283b'; });
    btn.addEventListener('click', () => ipcRenderer.send('cc:peer-home'));
    document.body.appendChild(btn);
    // 窄視窗時配對頁置中的內容會跑到鈕底下：頁面上緣留不夠就往下推（只加不減）
    const need = Math.ceil(btn.getBoundingClientRect().bottom + 12);
    if ((parseFloat(getComputedStyle(document.body).paddingTop) || 0) < need) document.body.style.paddingTop = need + 'px';
  });
}

// 分頁拖出成新視窗（#67）：本機畫面與遠端畫面都有（遠端畫面拖出 → 新視窗切到同一台電腦）。cc web 沒有這支 preload＝不提供拖出。
// 主行程只憑 e.sender 判斷是哪個視窗、哪台電腦的畫面，送來的內容一律再驗（對話 id 格式、id 清單長度）。
// remote：這一頁是不是遠端畫面（拖出時不改那台電腦存的 openTabs）。peerWindow：切換電腦選單的「在新視窗開啟」。
contextBridge.exposeInMainWorld('ccWin', {
  remote: remoteView,
  // id＝終端 id（#135）；sessionId 只有舊版頁面（遠端那台沒升級）會送，主行程當退路
  tabOut: (m) => ipcRenderer.invoke('cc:tab-out', { id: String((m && m.id) || '').slice(0, 80), sessionId: String((m && m.sessionId) || '').slice(0, 80), x: Number(m && m.x), y: Number(m && m.y) }),
  // 切換電腦選單的「在新視窗開啟」：主行程只認它自己電腦清單裡的網址（或這台自己），其他一律不開
  peerWindow: (url) => ipcRenderer.invoke('cc:peer-window', { url: String(url || '').slice(0, 2048) }),
  report: (ids) => ipcRenderer.send('cc:win-terms', Array.isArray(ids) ? ids.map(String).slice(0, 200) : []),
  foreign: () => ipcRenderer.invoke('cc:foreign-terms'),
  // 分頁拖回另一個視窗的分頁列＝合併（main.js 的 tabMerge 仲裁）：來源宣告拖曳開始／結束；目標放開時接手、接好後回報；
  // onTabDrag：別的視窗正在拖同一台工作台的分頁（目標的分頁列這時才接受放開）；onTabMoved：自己的分頁被別的視窗接走了（只關分頁）
  tabDrag: (m) => ipcRenderer.send('cc:tab-drag', { id: String((m && m.id) || '').slice(0, 80), sessionId: String((m && m.sessionId) || '').slice(0, 80) }),
  tabDragEnd: () => ipcRenderer.send('cc:tab-drag-end'),
  tabIn: () => ipcRenderer.invoke('cc:tab-in'),
  tabInDone: (ok) => ipcRenderer.send('cc:tab-in-done', !!ok),
  winEmpty: () => ipcRenderer.send('cc:win-empty'),
  onTabDrag: (cb) => { ipcRenderer.on('cc:tab-drag', (_e, on) => cb(!!on)); },
  onTabMoved: (cb) => { ipcRenderer.on('cc:tab-moved', (_e, id) => cb(String(id || ''))); },
});

// 系統標題列併進頂列 #top（main.js 的 titleBarStyle: 'hidden'）：只有 Electron 的 macOS／Windows 會掛 html.tb-inset，
// 同一份頁面給 cc web、遠端手機用時沒有這段，版面不變。視窗鈕（macOS 紅綠燈在左、Windows 三顆鈕在右）是實體像素、
// 不跟著頁面縮放，所以要留的寬度在這裡換成頁面 CSS px 寫進 --tb-l／--tb-r，style.css（門面，其餘樣式拆在 css/*.css）再除以 --ui×--fs（#top 在兩層 zoom 裡）。
// 頂列高度與顏色回報給 main.js：紅綠燈垂直置中、Windows 視窗鈕的高度與配色跟著頂列。
const plat = process.platform;
if (plat === 'darwin' || plat === 'win32') {
  const MAC_LIGHTS = 82; // 紅綠燈左緣到第三顆右側留白的寬度（實體 px）
  const root = () => document.documentElement;
  const hex = (c) => {
    const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(c || '');
    return m ? '#' + m.slice(1, 4).map((n) => Number(n).toString(16).padStart(2, '0')).join('') : null;
  };
  let last = '';
  const sync = () => {
    const top = document.getElementById('top');
    if (!top) return;
    const wz = webFrame.getZoomFactor() || 1;
    if (plat === 'darwin') root().style.setProperty('--tb-l', (MAC_LIGHTS / wz) + 'px');
    else {
      const wco = navigator.windowControlsOverlay;
      const r = wco && wco.getTitlebarAreaRect && wco.getTitlebarAreaRect();
      const right = r && r.width ? Math.max(0, window.innerWidth - (r.x + r.width)) : 0;
      root().style.setProperty('--tb-r', (right || 140 / wz) + 'px');
    }
    const cs = getComputedStyle(top);
    const msg = { h: Math.round(top.getBoundingClientRect().height * wz), bg: hex(cs.backgroundColor), fg: hex(cs.color) };
    const key = JSON.stringify(msg);
    if (key !== last && msg.h > 0) { last = key; ipcRenderer.send('cc:titlebar', msg); }
  };
  let queued = false;
  const later = () => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; sync(); }); } };
  ipcRenderer.on('cc:fullscreen', (_e, on) => { root().classList.toggle('tb-fs', !!on); later(); });
  // 遠端畫面蓋在本機頁面上時（main.js 的 syncChrome），本機頂列不當拖曳區，見 style.css（門面，另有 css/*.css）的 html.peer-over
  if (!remoteView) ipcRenderer.on('cc:peer-over', (_e, on) => { root().classList.toggle('peer-over', !!on); });
  window.addEventListener('DOMContentLoaded', () => {
    root().classList.add('tb-inset', plat === 'darwin' ? 'tb-mac' : 'tb-win');
    const top = document.getElementById('top');
    if (top) new ResizeObserver(later).observe(top);
    // 介面縮放（--ui／--fs 寫在 html）與配色（theme.js 把變數寫在 body 的 style）都會改頂列的大小或顏色
    const mo = new MutationObserver(later);
    mo.observe(root(), { attributes: true, attributeFilter: ['style'] });
    if (document.body) mo.observe(document.body, { attributes: true, attributeFilter: ['style', 'data-theme', 'class'] });
    window.addEventListener('resize', later); // 「檢視」選單的放大縮小（webFrame zoom）只會觸發 resize
    if (navigator.windowControlsOverlay) navigator.windowControlsOverlay.addEventListener('geometrychange', later);
    ipcRenderer.send('cc:titlebar-ready');
    later();
  });
}
