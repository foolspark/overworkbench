// Electron 自檢（CC_V2=1 CC_BOOT_TEST=1）：由 electron/main.js 注入 renderer，點過主要畫面並回傳觀察值。
// CC_BOOT_PTY=1 時另外真的開一個新對話（啟動 claude 但不送訊息）再關掉。
export default `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const q = (s) => document.querySelector(s);
  const qa = (s) => document.querySelectorAll(s);
  const key = (k, o = {}) => window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, ...o }));
  const out = {};
  for (let i = 0; i < 40 && !qa('#convlist .conv').length; i++) await sleep(150);
  out.convs = qa('#convlist .conv').length;
  out.groups = qa('#convlist .grp').length;
  out.actionbar = qa('#actionbar button').length;
  out.modelOpts = qa('#model-sel option').length;
  out.empty = !q('#empty').classList.contains('hide');
  key('k', { ctrlKey: true }); await sleep(300);
  out.palette = qa('.palette .it').length;
  const pin = q('.palette input'); if (pin) { pin.value = '/'; pin.dispatchEvent(new Event('input')); await sleep(100); out.paletteActions = qa('.palette .it').length; }
  key('Escape'); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await sleep(150);
  out.paletteClosed = !q('.layer');
  q('#kb-btn').click(); await sleep(900);
  out.kbItems = qa('.kb-it').length; out.kbChips = qa('.kb .kinds button').length;
  const first = q('.kb-it'); if (first) { first.click(); await sleep(700); out.kbDoc = !!q('.kb-doc .md'); out.kbDocLen = (q('.kb-doc .md') || {}).textContent?.length || 0; }
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await sleep(150);
  q('#settings-btn').click(); await sleep(300);
  out.setPages = [];
  for (const b of qa('.set-nav button')) { b.click(); await sleep(['Agent', '插件'].includes(b.textContent) ? 50 : 250); out.setPages.push(b.textContent + '=' + qa('.set-body .set-row, .set-body .act-row').length); }
  // Claude 端狀態要等 claude plugin list 回來
  // 慢的機器上切頁後設定頁可能還在重繪：等「插件」按鈕出現再點（CC-137）
  let plugNav = null;
  for (let i = 0; i < 40 && !(plugNav = [...qa('.set-nav button')].find((b) => b.textContent === '插件')); i++) await sleep(150);
  if (!plugNav) throw new Error('設定頁沒有「插件」分頁：' + [...qa('.set-nav button')].map((b) => b.textContent).join('|'));
  plugNav.click();
  for (let i = 0; i < 100 && !qa('.set-body .plug').length; i++) await sleep(150);
  out.plugCards = [...qa('.set-body .plug')].map((el) => el.querySelector('.ph b').textContent + (el.classList.contains('on') ? '(on)' : '')).join(',');
  out.plugClaude = [...qa('.set-body .plug-claude > div:first-child')].map((el) => el.textContent).join(' | ');
  out.issuesBtn = !q('#issues-btn').classList.contains('hide');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await sleep(150);
  q('#new-btn').click(); await sleep(700);
  out.ncProjects = qa('.nc-it').length; out.ncModel = qa('.layer select option').length;
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await sleep(150);
  const conv = q('#convlist .conv .more');
  if (conv) { conv.click(); await sleep(150); out.ctxItems = qa('.menu button').length; document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); }
  // 待辦：側欄徽章 → 完整清單逐列（id/負責/類型/狀態/優先）；接續卡片直接呼叫渲染函式，不必開分頁
  const esc = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  const cls = (el, pre) => (el ? ([...el.classList].find((c) => c.startsWith(pre)) || '').slice(pre.length) : '');
  out.issueBadges = [...qa('#convlist .grp-h .ib')].map((b) => cls(b, 'o-') + ':' + b.textContent).join(' ');
  const bd = q('#convlist .grp-h .ibadges');
  if (bd) {
    bd.click(); await sleep(600);
    out.issueNav = qa('.iss-nav button').length;
    out.issueRows = [...qa('.iss-list .issue')].map((el) => [el.querySelector('.iid').textContent, cls(el.querySelector('.irow .ichip'), 'o-'),
      (el.querySelector('.irow .ichip[class*="k-"]') || {}).textContent || '', cls(el.querySelector('.ist'), 's-'), cls(el, 'p-')].join('/'));
    out.issueWhen = qa('.iss-list .when').length; out.issueCode = qa('.iss-list code.cp').length;
    const me = q('.iss-list .ichip.o-me'); out.meColor = me ? getComputedStyle(me).color : '';
    const hi = q('.iss-list .issue.p-hi'); out.hiBar = hi ? getComputedStyle(hi).boxShadow : '';
    q('.iss-list .issue .ist').click(); await sleep(150); out.statusMenu = qa('.menu button').length;
    esc(); await sleep(100); esc(); await sleep(150);
  }
  const im = await import('/js/ui/issues.js');
  const hc = window.cc.S.convs.find((x) => x.handoff && x.handoff.structured);
  if (hc) {
    const el = im.renderHandoff(hc.handoff, hc, 'fallback');
    out.hoState = (el.querySelector('.ho-state') || {}).textContent || '';
    out.hoNext = (el.querySelector('.ho-next') || {}).textContent || '';
    out.hoBtns = [...el.querySelectorAll('.btns button')].map((b) => b.textContent).join('|');
    out.hoNoIssues = !el.querySelector('.iid');
    out.resume = im.resumeText(hc);
    const { dirKey } = await import('/js/store.js');
    const dd = window.cc.S.issues.get(dirKey(hc.projectCwd));
    if (dd) {
      const di = im.renderDirIssues(dd, hc);
      out.dirIssues = di.querySelectorAll('.issue.compact').length + '/' + di.querySelector('.btns button').textContent;
      out.dirMine = [...di.querySelectorAll('.issue.mine .iid')].map((x) => x.textContent).join(',') + '|' + ((di.querySelector('h3 .imine') || {}).textContent || '');
    }
  }
  // 需求 → 完整規格（T-042）：先點 #req-btn，再在 .menu 內找 label 部分（扣掉 .msub、.mdot 子元素、trim 後）等於「完整規格」的列點下；
  // 打開後要有步驟列與輸入表單。找不到需求鈕或該列就記 out.fatal（main.js 印出並以非 0 結束），不靜默略過
  const rb = q('#req-btn');
  out.specBtn = !!rb && !rb.classList.contains('hide');
  if (!out.specBtn) { out.fatal = '找不到需求鈕'; console.error('[boot-probe] 找不到需求鈕'); }
  else {
    rb.click(); await sleep(300);
    const row = [...qa('.menu button')].find((b) => { const c = b.cloneNode(true); c.querySelectorAll('.msub, .mdot').forEach((e) => e.remove()); return c.textContent.trim() === '完整規格'; });
    if (!row) { out.fatal = '找不到完整規格項'; console.error('[boot-probe] 找不到完整規格項'); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await sleep(150); }
    else {
      row.click(); await sleep(900);
      out.spec = [qa('.sp .stepper .st').length, !!q('.sp #f-raw'), qa('.sp .mode').length].join('/');
      q('.layer .box-h button.icon').click(); await sleep(200);
    }
  }
  out.layersLeft = qa('.layer').length;
  if (${JSON.stringify(!!process.env.CC_BOOT_PTY)}) {
    const t = await window.cc.T;
    q('#new-btn').click(); await sleep(700);
    const inp = q('.layer input.full'); if (inp) { inp.value = ''; inp.dispatchEvent(new Event('input')); }
    [...qa('.layer .box-f button')].find((b) => b.textContent === '開始').click();
    for (let i = 0; i < 40 && !t.tabs.length; i++) await sleep(150);
    await sleep(5000);
    const tab = t.tabs[0];
    out.ptyTab = !!tab; out.ptySession = tab ? tab.sessionId : null; out.ptyAlive = tab ? tab.alive : null;
    out.ptyText = tab ? tab.term.buffer.active.length : 0;
    if (tab) { [...qa('#tabs .tab .x')][0].click(); await sleep(500); out.ptyClosed = t.tabs.length === 0; }
  }
  return out;
})()`;
