// 拍證據截圖工具（CC-85）的畫面端：由 tools/shot.mjs 以 electron 啟動，不要直接跑。electron shot-electron.mjs <plan.json> <raw.json>
// 離屏 BrowserWindow＋paint 事件取幀（代理工作階段裡 capturePage 可能拿到舊幀或卡住），同一個行程起 v2 server、終端用假 PTY（不起真的 claude）。
// 只量不判：每張的步驟回傳值、預期的量測值、圖檔資訊、console 錯誤寫進 raw.json，判定與報告由 shot.mjs 做。
import { app, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { measureJs } from './shot-lib.mjs';

const [planFile, rawFile] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const plan = JSON.parse(fs.readFileSync(planFile, 'utf8'));
const raw = { shots: {}, consoleErrors: [], fatal: null };
const save = () => fs.writeFileSync(rawFile, JSON.stringify(raw, null, 1));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const MAX_BYTES = 2 * 1024 * 1024;
app.setPath('userData', path.join(plan.work, 'electron-data')); // 不和開著的工作台共用 userData（localStorage 鎖會卡約 6 秒）
app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  process.env.ELECTRON_RUN_AS_NODE = '1'; // server 用 process.execPath 起的子行程（背景工作、假指令）要當 node 跑
  let srv = null;
  try {
    const { start } = await import(pathToFileURL(path.join(plan.repo, 'v2', 'server', 'index.js')).href);
    const fakePty = () => ({ pid: 1, onData() {}, onExit() {}, write() {}, resize() {}, kill() {} });
    srv = await start({ port: 0, ptySpawn: fakePty });
    const W = plan.width, H = plan.height;
    delete process.env.ELECTRON_RUN_AS_NODE; // macOS 的 renderer 會繼承它、變成 node 而起不來：開視窗前拿掉，renderer 起來後再設回
    const win = new BrowserWindow({ width: W, height: H, show: false, webPreferences: { offscreen: true, backgroundThrottling: false } });
    let last = null;
    win.webContents.on('paint', (e, dirty, img) => { last = img; });
    win.webContents.setFrameRate(30);
    // Electron 新版把 level／message 放在事件物件上，舊版是位置參數
    win.webContents.on('console-message', (e, level, msg) => { const lv = e.level ?? level; if (lv === 'error' || lv === 3) raw.consoleErrors.push(String(e.message ?? msg)); });
    win.webContents.on('render-process-gone', (e, d) => raw.consoleErrors.push(`畫面行程結束：${d.reason}`));
    const url = plan.url ? (/^[a-z]+:/i.test(plan.url) && !/^[a-z]:[\\/]/i.test(plan.url) ? plan.url : pathToFileURL(plan.url).href) : srv.url;
    win.webContents.once('did-navigate', () => { process.env.ELECTRON_RUN_AS_NODE = '1'; }); // 早於頁面腳本，之後由畫面觸發的子行程照樣當 node 跑
    await win.loadURL(url);
    // 離屏視窗沒有焦點（hasFocus() 為 false、:focus-visible 不畫）：載入後才開焦點模擬，放在載入前會整支卡死
    try { win.webContents.debugger.attach(); await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true }); } catch (e) { raw.consoleErrors.push(`焦點模擬沒開成：${e.message}`); }
    await wait(plan.firstWait);

    const run = (js) => win.webContents.executeJavaScript(js, true);
    // 畫面裡找不到元素時回字串 'missing'，在這裡丟出可讀的錯誤（executeJavaScript 的例外訊息會被吃掉）
    const onEl = async (sel, body) => {
      const r = await run(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return 'missing'; ${body} })()`);
      if (r === 'missing') throw new Error(`找不到元素：${sel}`);
      return r;
    };
    const center = async (sel) => {
      const pt = await onEl(sel, "el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); const r = el.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };");
      const zf = win.webContents.getZoomFactor(); // 頁面有縮放時，CSS 座標要換成送進去的 DIP 座標
      return { x: Math.round(pt.x * zf), y: Math.round(pt.y * zf) };
    };
    const waitFor = async (sel, ms = 8000) => {
      for (const t0 = Date.now(); Date.now() - t0 < ms; await wait(100)) if (await run(`!!document.querySelector(${JSON.stringify(sel)})`)) return;
      throw new Error(`等了 ${ms} 毫秒還沒出現：${sel}`);
    };
    const frame = async () => { // 等一張新的畫面（invalidate 後的 paint），等不到就用最後一張
      const fresh = new Promise((r) => { win.webContents.once('paint', () => r()); setTimeout(r, 1500); });
      win.webContents.invalidate(); await fresh; await wait(150);
      return last;
    };

    for (const s of plan.shots) {
      const r = raw.shots[s.name] = { values: [], measures: [] };
      try {
        if (!s.keep) await run("window.cc?.closeAllLayers?.(); document.body.classList.remove('m-side', 'm-insp')");
        for (const st of s.steps) {
          if (st.click) await onEl(st.click, 'el.click(); return 1;');
          else if (st.mouse || st.wheel) {
            const pt = await center(st.mouse || st.wheel);
            if (st.wheel) win.webContents.sendInputEvent({ type: 'mouseWheel', x: pt.x, y: pt.y, deltaX: 0, deltaY: -(st.dy || 0), wheelTicksY: -(st.dy || 0) / 120, canScroll: true });
            else for (const type of ['mouseDown', 'mouseUp']) { win.webContents.sendInputEvent({ type, x: pt.x, y: pt.y, button: 'left', clickCount: 1 }); await wait(40); }
          } else if ('type' in st) { await onEl(st.type, 'el.focus(); return 1;'); win.webContents.insertText(st.text); }
          else if (st.key) for (const type of ['keyDown', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode: st.key, modifiers: st.mods || [] });
          else if (st.js) r.values.push(await run(st.js));
          else if (st.jsFile) r.values.push(await run(fs.readFileSync(path.resolve(plan.baseDir, st.jsFile), 'utf8')));
          if (st.waitFor) await waitFor(st.waitFor, st.timeout);
          await wait(st.wait ?? 300);
        }
        for (const e of s.expect) {
          try { r.measures.push(e.js ? { value: await run(e.js) } : await run(measureJs(e))); } catch (err) { r.measures.push({ error: err.message }); }
        }
        if (s.shot) {
          if (s.clip) await onEl(s.clip, "el.scrollIntoView({ block: 'nearest' }); return 1;");
          let img = await frame();
          if (!img) throw new Error('沒有拿到畫面（paint 事件沒來）');
          const k = img.getSize().width / W; // 實際像素／CSS 像素
          if (s.clip) {
            // clip 可以對到多個元素：取全部的聯集，外推 8px，夾在視窗內
            const b = await run(`(() => { const rs = [...document.querySelectorAll(${JSON.stringify(s.clip)})].map((e) => e.getBoundingClientRect()).filter((r) => r.width && r.height); if (!rs.length) return null; const x = Math.min(...rs.map((r) => r.left)), y = Math.min(...rs.map((r) => r.top)); return { x, y, w: Math.max(...rs.map((r) => r.right)) - x, h: Math.max(...rs.map((r) => r.bottom)) - y }; })()`);
            if (!b) throw new Error(`裁切目標看不見：${s.clip}`);
            const { width: iw, height: ih } = img.getSize();
            const x = Math.max(0, Math.floor((b.x - 8) * k)), y = Math.max(0, Math.floor((b.y - 8) * k));
            img = img.crop({ x, y, width: Math.min(iw - x, Math.ceil((b.w + 16) * k)), height: Math.min(ih - y, Math.ceil((b.h + 16) * k)) });
          }
          if (img.getSize().width > plan.maxWidth) img = img.resize({ width: plan.maxWidth });
          let q = s.quality, buf = img.toJPEG(q);
          while (buf.length > MAX_BYTES && q > 40) buf = img.toJPEG((q -= 15)); // 單檔 ≤ 2 MB：超過就降品質重壓
          const file = path.join(plan.out, s.name + '.jpg');
          fs.writeFileSync(file, buf);
          r.image = { file, ...img.getSize(), bytes: buf.length, quality: q };
        }
      } catch (e) { r.error = e.message; }
      save();
    }
  } catch (e) { raw.fatal = e.stack || e.message; }
  save();
  await srv?.shutdown?.().catch(() => {});
  app.exit(0);
});
