// settings.js — 設定頁；改了即存
import { h, toast, copyText, icon, withIcon, ago, keyHint } from '../util.js';
import { api, bus } from '../api.js';
import { S, saveSettings, loadActions, savePins, tabTui, plug, featureOn, setUpdate, updateNotify, dismissUpdate, markUpdateSeen, bgOk, bgPick } from '../store.js';
import { openLayer, ask, confirmBox } from './layer.js';
import { actionLabel, actionSub } from './palette.js';
import { openFeedback } from './feedback.js';
import { remoteWizard } from './remote.js';
import { peersData } from './peers.js';
import { WIZ_TEXT } from '../remotewizard.js';
import { themeList, findTheme, applyThemeVars, applyCurrentTheme, contrast, exportThemeJson, parseThemeImport } from '../theme.js';
import { resetSoftKeys } from '../softkeys.js';
import { isDefaultSoftKeys } from '../softkeys-map.js';
import { actionsFor } from '../tui-map.js';
import { actionEditorGroups, needsAgentText, agentScopeText } from '../agents-map.js';
import { PAGES, PAGE_IDS, resolvePage } from '../agentpage-map.js';
import { track } from '../track.js';
import { tierGroups } from '../registry-map.js';
import { agentsPage } from './agentpage.js';
import { slowGet, abortSlow } from './slowget.js';
import { save, sel, chk } from './setform.js';
import { packCard, packButtons, previewSections } from '../packs-map.js';
import { confirmText, SCOPES, knownProjects, pagerText, detailsView } from '../discover-map.js';

// 分類列（#120：8 個，「模型」「帳號」併進 Agent 頁；PAGES 在 agentpage-map.js）。舊頁名經 resolvePage 換成 Agent 頁的 Claude 列
let page = '一般';
let pendingFocus = null; // 舊頁名「帳號」「模型」：這次開 Agent 頁時展開哪一列、捲到哪一塊（用一次就清）

// focus（選用）：{ agent, focus:'account'|'model' }＝開 Agent 頁時展開那一列並捲到那一塊（命令面板的「帳號與長效 token」）
export function openSettings(p, focus = null) {
  if (p) { const r = resolvePage(p); page = r.page; pendingFocus = r.agent ? { agent: r.agent, focus: r.focus } : r.page === 'Agent' && focus?.agent ? focus : null; }
  if (!PAGES.includes(page)) page = '一般';
  const L = openLayer({ title: '設定', icon: 'settings', wide: true });
  const nav = h('div.set-nav'); const body = h('div.set-body');
  L.body.style.padding = '0';
  L.body.append(h('div.set', nav, body));
  // 每次重畫都畫進新容器：還沒跑完的非同步頁面只會寫進已拿掉的舊容器，不會混進新頁。soft＝背景畫好再換上（不閃「讀取中」）
  let gen = 0, drawn = null;
  const drawNav = () => nav.replaceChildren(...PAGES.map((x) => h('button', { class: x === page ? 'on' : '', on: { click: () => { page = x; draw(); } } },
    x, x === '關於' && updateNotify() && h('span.nav-dot', { title: '有新版本' }))));
  // fresh：資料變了才重畫（plugins-changed），慢請求要新的結果
  const draw = async (soft = false, fresh = false) => {
    const my = ++gen;
    if (drawn !== page) { abortSlow(); track(`settings.page.${PAGE_IDS[page]}`); } // 換頁：上一頁還沒回來的慢請求不要了；記一次頁籤使用（soft 重畫同一頁不記）
    drawn = page;
    drawNav();
    nav.querySelector('.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); // 手機版面的分類是橫向捲動的一列：選到的那個要看得到
    remoteDrawn = plug.switch('remote.remote');
    plugPageOpen = page === '插件'; plugJobBox.hidden = !plugPageOpen;
    renderPlugJobs(); bus.emit('plugin-jobs-shown');
    const el = h('div');
    if (!soft) body.replaceChildren(plugJobBox, el);
    const focus = page === 'Agent' ? pendingFocus : null; pendingFocus = null;
    await ({ 一般: general, 外觀: looks, 終端: terminal, Agent: agentsPage, 動作: actions, 插件: pluginsPage, 遠端存取: remotePage, 關於: about })[page](el, draw, go, { fresh, focus });
    if (soft && my === gen) body.replaceChildren(plugJobBox, el);
  };
  const go = (p) => { const r = resolvePage(p); page = r.page; pendingFocus = r.agent ? { agent: r.agent, focus: r.focus } : null; draw(); };
  let remoteDrawn = false;
  draw();
  markUpdateSeen(); // 打開設定＝看過提醒，設定鈕小點消失；「關於」旁的小點留著指出提醒在哪
  const off5 = bus.on('update', drawNav); const off6 = bus.on('app', drawNav);
  const off = bus.on('actions', () => { if (page === '動作') draw(); });
  const off2 = bus.on('themes-changed', () => { if (page === '外觀') draw(); }); // AI 配色完成時刷新清單
  // 遠端存取那一頁只在它自己的開關變了才重畫：別的插件開關不該把顯示中的 QR code 清掉
  const off3 = bus.on('plugins-changed', () => { if (page === '插件') draw(true, true); else if (page === '遠端存取' && remoteDrawn !== plug.switch('remote.remote')) draw(); });
  const off4 = bus.on('ws:job', ({ job }) => { if (job.kind === 'plugin' && page === '插件') renderPlugJobs(); });
  const close = L.close; L.close = async (v) => { off(); off2(); off3(); off4(); off5(); off6(); abortSlow(); plugPageOpen = false; const r = await close(v); bus.emit('plugin-jobs-shown'); return r; };
}

const row = (k, v, d) => h('div.set-row', h('div.k', k), h('div.v', v, d && h('div.d', d)));
const num = (val, lo, hi, on) => { const i = h('input', { type: 'number', min: lo, max: hi, value: val, style: { width: '90px' } }); i.onchange = () => on(Number(i.value)); return i; };

function general(b) {
  const se = S.settings;
  const cwdIn = h('input', { type: 'text', value: ['home', 'last'].includes(se.defaultCwd) ? '' : se.defaultCwd, placeholder: '自訂路徑', style: { flex: 1, minWidth: '240px' } });
  const mode = sel([['last', '上次使用的目錄'], ['home', '家目錄'], ['custom', '固定目錄…']], ['home', 'last'].includes(se.defaultCwd) ? se.defaultCwd : 'custom', (v) => { if (v !== 'custom') save({ defaultCwd: v }); cwdIn.classList.toggle('hide', v !== 'custom'); });
  cwdIn.classList.toggle('hide', mode.value !== 'custom'); cwdIn.onchange = () => cwdIn.value.trim() && save({ defaultCwd: cwdIn.value.trim() });
  b.append(
    row('新對話預設目錄', [mode, cwdIn]),
    row('開啟對話', sel([['single', '單擊'], ['double', '雙擊']], se.openMode, (v) => save({ openMode: v }))),
    row('側欄專案順序', sel([['talk', '最後對話'], ['updated', '最後更新'], ['name', '名稱']], se.projectSort || 'talk', (v) => save({ projectSort: v })), '最後對話＝你最後一次發言；最後更新＝對話檔最後寫入（含 Claude 回覆）。專案內的對話一律依最後對話。釘選的專案（專案標題右鍵或釘選鈕）固定在最上面，長按可拖曳排序。'),
    row('刪除對話前確認', chk(se.confirmDelete, (v) => save({ confirmDelete: v }))),
    row('關閉 App 前確認進行中的對話', chk(se.confirmQuitBusy !== false, (v) => save({ confirmQuitBusy: v })), '關閉 App（或 macOS 關最後一個視窗）時，若有本機對話正在思考或執行工具，先跳出確認。在確認視窗勾「不再提醒」會關掉這個選項。'),
    row('資訊欄顯示 SESSION', chk(se.sessionInfo !== false, (v) => save({ sessionInfo: v })), '資訊欄的「SESSION」分類：模型、session 名稱、session ID（點名稱或 ID 可複製）。要把內容交給別的對話，用動作列的「傳給…」。'),
    row('送出前先確認內容', chk(se.editBeforeSend, (v) => save({ editBeforeSend: v })), '按「接續」的選項或待辦「交給 Claude」時，先跳輸入框讓你修改字句；關閉則直接送出。'),
  );
}
const SWATCH_KEYS = ['bg', 'panel', 'fg', 'accent', 'ok', 'warn', 'danger', 'c-me', 'c-claude', 'c-ext'];
const swatches = (c) => h('span.sw-strip', SWATCH_KEYS.map((k) => h('i', { style: { background: c[k] }, title: `--${k} ${c[k]}` })));
function themeSelect(cur, redraw) {
  const s = h('select');
  const groups = [...Object.entries(S.themes.kinds || {}), ['custom', '自訂'], ['pack', '使用者包']];
  for (const [kind, label] of groups) {
    const list = themeList().filter((t) => t.kind === kind);
    if (list.length) s.append(h('optgroup', { label }, list.map((t) => h('option', { value: t.key }, t.name))));
  }
  s.value = cur;
  s.onchange = async () => { await save({ theme: s.value }); redraw(); };
  return s;
}
function looks(b, redraw) {
  const se = S.settings;
  const cur = findTheme(se.theme);
  const customs = se.customThemes || [];
  const full = plug.switch('themes.themes');
  b.append(
    row('配色模板', [themeSelect(cur ? se.theme : 'dark', redraw), cur && swatches(cur.c)], full ? '想微調就「以此為底新增自訂模板」。' : '目前只有核心的深色／淺色。啟用「配色模板」插件（設定 → 插件）可用全部 20 套、自訂與 AI 配色。'),
    row('介面縮放（%）', num(se.uiScale, 80, 150, (v) => save({ uiScale: v })), '整體介面（含版面間距），不含終端文字。'),
    row('文字大小（%）', num(se.fontScale, 80, 160, (v) => save({ fontScale: v })), '只放大介面文字，終端字級另外設定。'),
    row('分頁自適應寬度', chk(se.tabAutoWidth, (v) => save({ tabAutoWidth: v })), '分頁平均分配分頁欄寬度，一次顯示全部；分頁越多越窄。關閉時用拖拉分頁右緣設定的固定寬度。'),
  );
  if (!full) return;
  b.append(
    h('h3', { style: { margin: '18px 0 4px' } }, `自訂模板（${customs.length}/${S.themes.maxCustom}）`),
    h('div', { style: { display: 'flex', gap: '8px', margin: '6px 0 4px', alignItems: 'center' } },
      h('button.primary', { disabled: customs.length >= S.themes.maxCustom, on: { click: () => editTheme(null, se.theme, redraw) } }, withIcon('plus', '以目前模板為底新增')),
      bgOk('aitheme') && h('button', { disabled: customs.length >= S.themes.maxCustom, title: '輸入風格關鍵詞，AI 上網查色票後直接生成一個自訂模板', on: { click: () => aiTheme() } }, withIcon('sparkles', 'AI 配色')), // 沒有 runner 做得到就不出現（#116）
      h('button', { disabled: customs.length >= S.themes.maxCustom, on: { click: () => importThemes(redraw) } }, withIcon('import', '匯入')),
      customs.length > 1 && h('button', { on: { click: () => exportThemes(customs, '全部自訂模板') } }, withIcon('share', '全部匯出')),
      h('span.dim', '改 20 個顏色，邊改邊即時預覽；取消就還原。')),
    ...customs.map((t) => h('div.act-row',
      h('span.an', t.name), swatches(t.c), h('span.ag', t.id === se.theme ? '使用中' : ''),
      t.id !== se.theme && h('button', { on: { click: async () => { await save({ theme: t.id }); redraw(); } } }, '套用'),
      h('button', { on: { click: () => editTheme(t, null, redraw) } }, '編輯'),
      h('button', { title: '複製到剪貼簿並另存成 .json 檔', on: { click: () => exportThemes([t], t.name) } }, '匯出'),
      h('button', { disabled: customs.length >= S.themes.maxCustom, on: { click: () => editTheme({ ...t, id: null, name: t.name + ' 複本' }, null, redraw) } }, '複製'),
      h('button.danger', { on: { click: async () => {
        if (!(await confirmBox(`刪除自訂模板「${t.name}」？`, { danger: true, ok: '刪除' }))) return;
        await save({ customThemes: customs.filter((x) => x.id !== t.id), ...(t.id === se.theme ? { theme: 'dark' } : {}) }); redraw();
      } } }, '刪除'))),
  );
}

// 背景工作的一般模型（D23）＝執行那個 agent 的 toolModel；'default'＝CLI 預設
const toolModelOf = (id) => { const m = S.settings.agents?.[id || 'claude']?.toolModel || 'sonnet'; return m === 'default' ? 'CLI 預設' : m; };
// AI 配色走背景 job；完成後由 app.js 的 job 監聽刷新設定並提示
async function aiTheme() {
  const kw = h('input.full', { type: 'text', placeholder: '例：深海藍、復古終端綠、櫻花粉、賽博龐克、高對比淺色', maxLength: 80 });
  const apply = h('input', { type: 'checkbox', checked: true });
  const extra = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px', width: 'min(520px, 76vw)' } }, kw,
    h('label', apply, ' 完成後直接套用'),
    h('div.dim', { style: { fontSize: '12px' } }, `用「AI 工具模型」（${toolModelOf(bgPick('aitheme')?.agent)}）上網查色票，約 1–3 分鐘；字色對比不足會自動修正。可以關掉這個視窗，完成後會出現在自訂模板。`));
  setTimeout(() => kw.focus(), 0);
  if (!(await ask({ title: 'AI 配色', icon: 'sparkles', extra, ok: '開始生成' }))) return;
  if (!kw.value.trim()) return toast('請輸入風格關鍵詞', { err: true });
  const r = await api.post('/api/themes/ai', { keyword: kw.value.trim(), apply: apply.checked });
  toast(r.ok ? '已開始 AI 配色，進度在右上角' : r.error, { err: !r.ok });
}

// 匯出：同時複製到剪貼簿（貼到聊天就能分享）並下載成 .json 檔
function exportThemes(list, label) {
  const json = list.length === 1 ? exportThemeJson(list[0]) : '[\n' + list.map(exportThemeJson).join(',\n') + '\n]';
  const copied = copyText(json);
  const a = h('a', { href: URL.createObjectURL(new Blob([json], { type: 'application/json' })), download: label.replace(/[\\/:*?"<>|]/g, '_') + '.cc-theme.json' });
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast(copied ? `已匯出「${label}」：已複製到剪貼簿，並另存成檔案` : `已匯出「${label}」成檔案（剪貼簿複製失敗）`);
}
async function importThemes(redraw) {
  const text = h('textarea', { placeholder: '把別人分享的模板 JSON 貼在這裡，或按下方「選擇檔案」', style: { width: 'min(560px, 76vw)', height: '200px', fontFamily: 'monospace', fontSize: '12px' } });
  const file = h('input', { type: 'file', accept: '.json,application/json', style: { display: 'none' }, on: { change: async () => { if (file.files[0]) text.value = await file.files[0].text(); } } });
  const extra = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } }, text,
    h('div', file, h('button', { on: { click: () => file.click() } }, withIcon('folder-open', '選擇檔案…')), h('span.dim', { style: { marginLeft: '8px' } }, '格式：{ ccTheme, name, base, colors }，也可以是陣列。')));
  if (!(await ask({ title: '匯入自訂模板', extra, ok: '匯入' }))) return;
  let items;
  try { items = parseThemeImport(text.value); } catch (e) { return toast(e.message, { err: true }); }
  const customs = (S.settings.customThemes || []).slice();
  const room = S.themes.maxCustom - customs.length;
  if (room <= 0) return toast(`自訂模板已達上限 ${S.themes.maxCustom} 個`, { err: true });
  const names = new Set(customs.map((t) => t.name));
  const added = items.slice(0, room).map((it, i) => {
    let name = it.name; while (names.has(name)) name += '（匯入）'; names.add(name);
    return { id: 'custom-' + (Date.now() + i).toString(36), name, base: it.base, c: it.c };
  });
  const r = await saveSettings({ customThemes: [...customs, ...added] });
  if (!r.ok) return toast(r.error || '匯入失敗', { err: true });
  const missing = items.reduce((n, it) => n + it.missing, 0);
  toast(`已匯入 ${added.length} 個模板${items.length > added.length ? `（超過上限，略過 ${items.length - added.length} 個）` : ''}${missing ? `；缺 ${missing} 個顏色已用底稿補上` : ''}`);
  redraw();
}

// 自訂模板編輯器：t＝要編輯的模板（id 為 null 表示新增／複製），baseKey＝新增時的底稿
const CHECKS = [['fg', 'bg', '主要文字／背景'], ['fg', 'panel', '主要文字／卡片'], ['fg', 'term-bg', '終端文字／終端背景'], ['dim', 'panel', '次要文字／卡片'],
  ['accent', 'panel', '強調色文字／卡片'], ['on-accent', 'accent', '按鈕文字／強調色'], ['warn', 'panel', '用量 ≥65%／卡片'], ['danger', 'panel', '用量 ≥85%／卡片']];
async function editTheme(t, baseKey, redraw) {
  const base = t || findTheme(baseKey) || findTheme('dark');
  const c = { ...base.c };
  const name = h('input.full', { type: 'text', value: t ? t.name : `我的 ${base.name}`, placeholder: '模板名稱', maxLength: 40 });
  const inputs = {};
  const hints = h('div.th-hints');
  const update = () => {
    applyThemeVars(c);
    hints.replaceChildren(...CHECKS.map(([f, bg, label]) => {
      const v = contrast(c[f], c[bg]);
      return h('span', { class: v < 4.5 ? 'bad' : '' }, withIcon(v < 4.5 ? 'triangle-alert' : 'check', `${label} ${v.toFixed(1)}`));
    }));
  };
  const setColor = (k, v) => { c[k] = v.toLowerCase(); inputs[k].pick.value = c[k]; inputs[k].hex.value = c[k]; update(); };
  const baseSel = h('select', themeList().filter((x) => x.kind !== 'custom').map((x) => h('option', { value: x.key }, x.name)));
  baseSel.value = t?.base || base.base || base.key;
  const resetBtn = h('button', { on: { click: () => { const b2 = findTheme(baseSel.value); if (b2) for (const k of Object.keys(c)) setColor(k, b2.c[k]); } } }, '套用底稿的全部顏色');
  const grid = h('div.th-grid', (S.themes.vars || []).map(([k, use]) => {
    const pick = h('input', { type: 'color', value: c[k], on: { input: () => setColor(k, pick.value) } });
    const hex = h('input', { type: 'text', value: c[k], maxLength: 7, style: { width: '76px' },
      on: { change: () => (/^#[0-9a-f]{6}$/i.test(hex.value.trim()) ? setColor(k, hex.value.trim()) : (hex.value = c[k])), keydown: (e) => { if (e.key === 'Enter') { e.stopPropagation(); hex.blur(); } } } });
    inputs[k] = { pick, hex };
    return h('div.th-row', pick, hex, h('code', '--' + k), h('span.dim', use));
  }));
  const extra = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px', width: 'min(720px, 80vw)' } },
    name, h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center' } }, h('span', '底稿'), baseSel, resetBtn),
    hints, grid);
  update();
  const ok = await ask({ title: t?.id ? '編輯自訂模板' : '新增自訂模板', extra, ok: '儲存並套用' });
  if (!ok) { applyCurrentTheme(); return; } // 取消／Esc：還原成目前設定的模板
  const customs = (S.settings.customThemes || []).slice();
  const id = t?.id || 'custom-' + Date.now().toString(36);
  const entry = { id, name: name.value.trim() || '未命名模板', base: baseSel.value, c };
  const i = customs.findIndex((x) => x.id === id);
  if (i >= 0) customs[i] = entry; else customs.push(entry);
  await save({ customThemes: customs, theme: id });
  applyCurrentTheme(); // 儲存失敗時也要把預覽色還原成實際設定
  redraw();
}
function terminal(b, redraw) {
  const se = S.settings;
  // 手機特殊鍵列的還原（#55：順序與顯示一起；鍵列設定清單底部也有一顆，兩邊都走 resetSoftKeys）
  const custom = !isDefaultSoftKeys(S.app.softkeyOrder, S.app.softkeyHidden);
  const resetKeys = h('button.set-reset-softkeys', { disabled: !custom, on: { click: async () => {
    resetKeys.disabled = true;
    await resetSoftKeys();
    redraw(true);
  } } }, custom ? '還原預設順序與顯示' : '目前是預設');
  const font = h('input', { type: 'text', value: se.termFont, style: { flex: 1 } }); font.onchange = () => save({ termFont: font.value });
  b.append(
    row('字型', font),
    row('字級', num(se.termFontSize, 8, 28, (v) => save({ termFontSize: v }))),
    row('捲動緩衝（行）', num(se.termScrollback, 100, 100000, (v) => save({ termScrollback: v }))),
    row('游標閃爍', chk(se.termCursorBlink, (v) => save({ termCursorBlink: v }))),
    row('手機特殊鍵列', resetKeys, '觸控裝置上終端下方的那一列按鍵。在鍵列上按齒輪鈕可調整順序、隱藏不用的鍵；這裡把順序與顯示都還原成預設。'),
  );
}
export async function editAction(a = null) {
  const name = h('input.full', { type: 'text', value: a?.name || '', placeholder: '名稱（顯示在按鈕上）' });
  const group = h('input', { type: 'text', value: a?.group || '我的', style: { width: '140px' } });
  const text = h('textarea', { placeholder: '要送進對話的文字。含 <佔位> 時預設只填入、不送出。' }); text.value = a?.text || '';
  const desc = h('input.full', { type: 'text', value: a?.desc || '', placeholder: '說明（選填）' });
  const submit = h('input', { type: 'checkbox', checked: a ? a.submit !== false : true });
  const pin = h('input', { type: 'checkbox', checked: a ? S.actions.pins.includes(a.id) : true });
  const extra = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } }, name, text, desc,
    h('div', { style: { display: 'flex', gap: '14px', alignItems: 'center' } }, h('label', '分組 ', group), h('label', submit, ' 送出（取消＝只填入）'), h('label', pin, ' 釘在動作列')));
  const ok = await ask({ title: a ? '編輯動作' : '新增動作', extra, ok: '儲存' });
  if (!ok) return;
  const r = await api.post('/api/actions/save', { id: a?.id, name: name.value, text: text.value, desc: desc.value, group: group.value, submit: submit.checked, agents: a?.agents }); // agents：手動標過的就留著（畫面沒有這欄）
  if (!r.ok) return toast(r.error, { err: true });
  const pins = S.actions.pins.filter((x) => x !== r.action.id); if (pin.checked) pins.push(r.action.id);
  await savePins(pins); toast('已儲存');
}
function actions(b) {
  const pins = new Set(S.actions.pins);
  const flipPin = async (id) => { const p = S.actions.pins.filter((x) => x !== id); if (!pins.has(id)) p.push(id); await savePins(p); };
  const rowOf = (a) => h('div.act-row',
    h('input', { type: 'checkbox', checked: pins.has(a.id), disabled: !!a.other, title: a.other ? '不適用目前分頁的 agent，不能釘在這裡的動作列' : '釘在動作列', on: { change: () => flipPin(a.id) } }),
    h('span.an', { title: a.text || a.desc }, actionLabel(a)), h('span.ag', actionSub(a)),
    a.user && h('button', { on: { click: () => editAction(a) } }, '編輯'),
    a.user && h('button.danger', { on: { click: async () => { if (await confirmBox(`刪除動作「${a.name}」？`, { danger: true, ok: '刪除' })) { await api.post('/api/actions/delete', { id: a.id }); loadActions(); } } } }, '刪除'));
  const groups = actionEditorGroups(actionsFor(S.actions.list, tabTui(null)), S.actions.custom); // custom＝全部自訂動作、不依分頁 agent 過濾（#90）；canonical 動作依這份清單所屬 agent 的 TuiProfile 補上 text（#77）
  b.append(h('div', { style: { display: 'flex', gap: '8px', marginBottom: '10px' } }, h('button.primary', { on: { click: () => editAction() } }, withIcon('plus', '新增動作')),
    h('span.dim', { style: { alignSelf: 'center' } }, keyHint('勾選＝釘在終端下方的動作列；全部動作都能用 Ctrl+K 輸入 / 搜尋。'))));
  for (const g of ['我的動作', '內建', 'Skills']) if (groups[g].length) b.append(h('h3', { style: { margin: '14px 0 4px' } }, `${g}（${groups[g].length}）`), ...groups[g].map(rowOf));
}

// 每個插件：App 端開關（立即生效）＋Claude 端安裝（Claude Code plugin，新開的對話才套用）；核心不能關
const CORE_FEATURES = ['專案／對話側欄、釘選', '內嵌終端：開新、resume、貼上、/clear 重綁', '歸檔／還原／刪除、改名、AI 命名', keyHint('動作列＋Ctrl+K（找對話、全文搜尋內文；內建 slash、自訂動作、Skills 自動列出）'), '設定：一般、外觀、終端、Agent（模型、帳號）、動作'];
// [圖示, 語意色, 文字]
const CLAUDE_STATE = {
  plugin: ['circle-check', 'ok', '已安裝（Claude Code plugin）'], manual: ['circle-check', 'ok', '已安裝（手動：放在 ~/.claude 的 hooks／skills）'],
  partial: ['triangle-alert', 'warn', '只手動裝了一部分'], none: ['download', 'dim', '未安裝'], unknown: ['circle-help', 'dim', '查不到（claude 無法執行）'],
};
const claudeState = (st, ver) => { const [ic, cls, text] = CLAUDE_STATE[st] || CLAUDE_STATE.unknown; return withIcon(ic, text + (ver ? `　v${ver}` : ''), cls); };
const remotePage = (b) => b.append(remoteWizard());

// 插件頁開著時，插件 job 的進度與結果只畫在本頁（app.js 據此不再出頂列標籤與 toast），避免同一件事三處顯示
const plugJobBox = h('div.plug-jobs');
let plugPageOpen = false;
const plugSeen = new Set(); // 在本頁看過結果的 job，離開本頁後頂列也不再重複顯示
export const pluginJobsShown = (job) => plugPageOpen || (!!job && plugSeen.has(job.id));
const plugDismissed = new Set();
let plugTimer = 0;
// 只顯示最新一筆：執行中一直在；成功 5 秒後收掉；失敗／取消留到按關閉或下一個操作
function renderPlugJobs() {
  clearTimeout(plugTimer);
  const j = [...S.jobs.values()].filter((x) => x.kind === 'plugin').sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0))[0];
  const age = j ? Date.now() - (j.endedAt || 0) : 0;
  if (plugPageOpen) for (const x of S.jobs.values()) if (x.kind === 'plugin' && x.status !== 'running') plugSeen.add(x.id);
  const show = j && !plugDismissed.has(j.id) && (j.status === 'running' || (j.status === 'done' ? age < 5000 : age < 600000));
  if (!show) return plugJobBox.replaceChildren();
  if (j.status === 'done') plugTimer = setTimeout(renderPlugJobs, 5000 - age + 50);
  plugJobBox.replaceChildren(h('div.plug-job', { class: j.status },
    j.status === 'running' ? icon('loader-circle', 'spin') : j.status === 'done' ? icon('circle-check', 'ok') : icon('triangle-alert', 'danger'),
    h('div', h('b', j.label), h('div.dim', j.status === 'running' ? (j.message || '執行中…') : j.status === 'done' ? (j.result?.note || '完成') : j.status === 'cancelled' ? '已取消' : (j.error || '失敗'))),
    j.status === 'running' ? h('button', { on: { click: () => api.post(`/api/jobs/${j.id}/cancel`) } }, '取消')
      : h('button.icon', { title: '關閉', 'aria-label': '關閉', on: { click: () => { plugDismissed.add(j.id); renderPlugJobs(); } } }, icon('x'))));
}
async function pluginsPage(b, redraw, go, { fresh = false } = {}) {
  // Claude 端安裝與其他 Claude Code 插件：codex 分頁不顯示（#86）；claude 沒啟用也不顯示（R13，伺服器那邊也不跑 claude plugin list）；App 端開關照常
  const mk = featureOn('marketplace');
  b.append(h('div.dim', featureOn('marketplace', null) ? '讀取插件狀態…（會執行 claude plugin list，約數秒）' : '讀取插件狀態…'));
  const [r, ext] = await Promise.all([slowGet('/api/plugins', { fresh }), mk ? externalPlugins({ fresh }) : null]);
  if (r.aborted || ext === false) return; // 已離開這一頁
  b.replaceChildren();
  if (!r.ok) { b.append(h('div.dim', '讀取失敗：' + (r.error || ''))); return; }
  const claudeOp = async (p, op) => {
    const verb = { install: '安裝', uninstall: '移除', update: '更新' }[op];
    const what = op === 'install' ? `會執行：\nclaude plugin marketplace add ${r.root}\nclaude plugin install ${p.claude.pluginId}\n\n會寫入 ~/.claude/settings.json（enabledPlugins）。新開的對話才會套用。`
      : `會執行 claude plugin ${op} ${p.claudeStatus?.pluginId || p.claude.pluginId}。已開著的對話要重開才會套用。`; // 已安裝的顯示實際 id（舊機器是 @cc-workbench）
    if (!(await confirmBox(what, { title: `${verb}「${p.name}」的 Claude 端`, ok: verb, danger: op === 'uninstall' }))) return;
    const j = await api.post('/api/plugins/claude', { id: p.id, op });
    if (!j.ok) toast(j.error, { err: true });
  };
  const card = (p) => {
    const cs = p.claudeStatus;
    const locked = p.id === 'remote' && peersData()?.remote === true; // 從遠端連進來的裝置不能開關遠端存取（伺服器也會擋）
    const need = needsAgentText(S.agents, p, S.settings); // claude 專屬插件、claude 沒啟用：開關停用＋旁註（D20；伺服器也不讓打開）
    const claudeRow = mk && p.claude && h('div.plug-claude',
      h('div', h('b', 'Claude 端　'), cs ? claudeState(cs.state, cs.version) : '—',
        cs?.state === 'none' && h('button.primary', { on: { click: () => claudeOp(p, 'install') } }, withIcon('download', '安裝')),
        cs?.state === 'plugin' && cs.outdated && h('button', { on: { click: () => claudeOp(p, 'update') } }, `更新到 v${p.claude.version}`),
        cs?.state === 'plugin' && h('button.danger', { on: { click: () => claudeOp(p, 'uninstall') } }, '移除')),
      h('ul', p.claude.provides.map((x) => h('li', x))),
      (cs?.state === 'manual' || cs?.state === 'partial') && h('div.dim', `由 ~/.claude 手動安裝的 ${cs.manualFound.join('、')} 提供。要改用 plugin，先移除這些（hook 從 settings.json 拿掉、skill 資料夾移走），否則會重複執行。`),
      p.on && cs && (cs.state === 'none' || cs.state === 'partial') && p.claude.without && h('div.plug-warn', withIcon('triangle-alert', '沒裝 Claude 端：' + p.claude.without, 'warn')));
    if (p.user) return packCardEl(p, need);
    // 開關存檔後伺服器推 changed/plugins，整頁重畫
    return h('div.plug', { class: p.on ? 'on' : '' },
      h('div.ph', h('span.pi', icon(p.icon)), h('b', p.name), h('span.dim', p.version && `v${p.version}`),
        need ? h('span.plug-need.dim', need) : null, // '' 會變成空的文字節點：只用 claude 時這一列的 DOM 與改動前相同
        h('label.pt', { title: locked ? WIZ_TEXT.remoteToggle : need || null }, Object.assign(chk(p.on, async (v) => { const x = await api.post('/api/plugins/toggle', { id: p.id, on: v }); toast(x.ok ? `${p.name}：${v ? '已啟用' : '已停用'}` : x.error, { err: !x.ok }); }), { disabled: locked || !!need || p.tier === 'core' }), ' 啟用')), // 核心級：開關停用（伺服器也擋）
      h('div.pd', p.desc), h('div.plug-scope.dim', agentScopeText(S.agents, p)),
      // 功能清單與 Claude 端安裝列收在預設收合的 details 裡：每包一列（T-038 O-15）
      h('details.plug-more', h('summary', '功能與 Claude 端'),
        h('div', h('b', 'App 端　'), h('span.dim', p.explicit ? '隨 repo 內建，預設關閉；開關立即生效' : '隨 repo 內建，開關立即生效')), h('ul', p.features.map((x) => h('li', x))), claudeRow),
      p.id === 'remote' && h('div.plug-opt', h('button', { on: { click: () => go('遠端存取') } }, withIcon('settings', WIZ_TEXT.openPage))), // 步驟、配對、裝置清單都在那一頁
      p.id === 'tabcolor' && h('label.plug-opt', chk(S.settings.tabColorFill, (v) => save({ tabColorFill: v })), ' 顏色填滿分頁標籤', h('span.dim', '（關閉＝只有上框色條）')));
  };
  // 使用者插件包（T-011）：和內建卡片並列、標「使用者」；開關照內建（伺服器同步 Claude 端 enable／disable），Git 來源可更新，都可移除
  const packCardEl = (p, need) => {
    const pc = packCard(p), btns = packButtons(p);
    return h('div.plug.user', { class: p.on ? 'on' : '', dataset: { pack: p.id } },
      h('div.ph', h('span.pi', icon(p.icon || 'puzzle')), h('b', p.name), h('span.dim', p.version && `v${p.version}`), h('span.plug-user', pc.userTag),
        need ? h('span.plug-need.dim', need) : null,
        h('label.pt', { title: need || null }, Object.assign(chk(p.on, async (v) => { const x = await api.post('/api/plugins/toggle', { id: p.id, on: v }); toast(x.ok ? `${p.name}：${v ? '已啟用' : '已停用'}` : x.error, { err: !x.ok }); }), { disabled: !!need }), ' 啟用')),
      p.desc && h('div.pd', p.desc), h('div.plug-scope.dim', agentScopeText(S.agents, { agents: p.agents, claude: p.pack?.claude })),
      h('div', h('b', 'App 端　'), h('span.dim', pc.appLine)), h('ul', pc.contents.map((x) => h('li', x))),
      h('div.plug-opt',
        btns.includes('update') && h('button', { dataset: { op: 'update' }, on: { click: () => updatePack(p) } }, withIcon('refresh-cw', '更新')),
        btns.includes('remove') && h('button.danger', { dataset: { op: 'remove' }, on: { click: () => removePack(p) } }, withIcon('trash-2', '移除'))));
  };
  // 分頁：內建／使用者包／其他 Claude Code 插件／找插件（後兩個 claude 專屬）；切換只換顯示，不重抓
  const builtin = r.list.filter((p) => !p.user), user = r.list.filter((p) => p.user);
  const groups = tierGroups(builtin);
  const tabs = [
    ['builtin', `內建插件（${builtin.length}）`, () => [
      // 三區：核心（CORE_FEATURES 固定列出，不看 registry；再列 tier=core 的插件，開關停用）／建議（預設開）／選用（收合，預設關閉）
      h('div.plug-zone', { dataset: { tier: 'core' } }, h('h3', '核心'),
        h('div.plug.core', h('div.ph', h('span.pi', icon('blocks')), h('b', '核心'), h('span.dim', '最小啟動，不能關閉')), h('ul', CORE_FEATURES.map((x) => h('li', x)))),
        ...groups.core.map(card)),
      h('div.plug-zone', { dataset: { tier: 'recommended' } }, h('h3', `建議（${groups.recommended.length}）`, h('span.dim', '　預設開啟，可以關')), ...groups.recommended.map(card)),
      h('details.plug-zone', { dataset: { tier: 'optional' } }, h('summary', `選用（${groups.optional.length}）`, h('span.dim', '　預設關閉，要用再開')), ...groups.optional.map(card)),
      h('div.dim', { style: { marginTop: '10px', lineHeight: 1.7 } }, mk && `Claude 端是 Claude Code 官方 plugin，從本機 marketplace「${r.marketplace}」（${r.root}）安裝；搬了 repo 位置後按安裝或更新會自動重新登記。`)]],
    ['user', `使用者包（${user.length}）`, () => [
      h('div.plug-opt.pack-install', h('button', { on: { click: () => installPackDialog() } }, withIcon('plus', '安裝插件包（測試功能）')), h('span.dim', '　本機資料夾或 Git 網址；只收動作、配色與 Claude 端 skills／hooks，安裝前會列出每條 hook 的指令')),
      ...(user.length ? user.map(card) : [h('div.dim', '還沒有安裝使用者插件包')])]],
    ...(ext ? [['ext', '其他 Claude Code 插件', () => [ext]]] : []),
    ...(mk ? [['discover', '找插件（測試功能）', () => [discoverCard()]]] : []), // claude 專屬，codex 分頁比照 featureOn('marketplace') 不顯示
  ];
  if (!tabs.some(([k]) => k === plugTab)) plugTab = 'builtin';
  const body = h('div.plug-tab-body');
  const bar = h('div.plug-tabs');
  const show = () => {
    bar.replaceChildren(...tabs.map(([k, t]) => h('button.chip', { class: k === plugTab ? 'on' : '', dataset: { tab: k }, on: { click: () => { plugTab = k; show(); } } }, t)));
    body.replaceChildren(...tabs.find(([k]) => k === plugTab)[2]());
  };
  show();
  const legend = h('div.plug-legend', h('span', h('i.l-on'), '啟用'), h('span', h('i.l-off'), '未啟用'), h('span', h('i.l-none'), '未安裝（找插件）'));
  b.append(bar, legend, body);
}
let plugTab = 'builtin'; // 插件頁目前的分頁（重畫時保留）

// ── 使用者插件包的安裝、更新、移除（T-011 R6）：先預覽（列出動作、配色、skill、每條 hook 的指令全文），按確認才裝 ──
// Git 來源的預覽與更新預覽是長任務（clone）：回 job，等它結束再畫確認框
async function jobResult(r) {
  if (!r.ok) throw new Error(r.error || '失敗');
  if (!r.job) return r;
  for (;;) {
    const j = (await api.get('/api/jobs')).jobs?.find((x) => x.id === r.job.id);
    if (j && j.status === 'done') return j.result;
    if (!j || j.status !== 'running') throw new Error(j?.error || '下載失敗');
    await new Promise((ok) => setTimeout(ok, 400));
  }
}
const previewEls = (preview, diff) => previewSections(preview, diff).map((s) => h('div.pack-sec', { dataset: { sec: s.key } }, h('b', s.title),
  h('ul', s.items.map((it) => h('li', { class: it.status || '' },
    it.statusText && h('span.pack-st', it.statusText), it.event && h('span.dim', `${it.event}${it.matcher ? `（${it.matcher}）` : ''}　`),
    it.mono ? h('code.pack-cmd', it.text) : h('span', it.text), it.sub && h('div.dim.pack-sub', it.sub),
    it.old && h('div.pack-old', h('span.dim', '原本：'), h('code.pack-cmd', it.old)))))));
// 確認框：取消＝丟掉預覽（Git 的暫存 clone 一起清掉），確認＝送出安裝或更新（長任務，進度在頁頂的工作列）
function confirmPack({ title, preview, diff = null, previewId, okText, confirmPath }) {
  const L = openLayer({ title, icon: 'puzzle', wide: true, cls: 'pack-confirm', onClose: () => { if (!done) api.post('/api/plugins/packs/cancel', { previewId }); } });
  let done = false;
  L.body.append(...[h('div.pd', `${preview.name}（${preview.id}）${preview.version ? ' v' + preview.version : ''}`), preview.desc && h('div.dim', preview.desc), ...previewEls(preview, diff),
    !preview.claude && h('div.dim', '這個包沒有 Claude 端（不會呼叫 claude）。')].filter(Boolean)); // 原生 append 會把 false 印成文字
  L.setFoot(h('button', { on: { click: () => L.close() } }, '取消'),
    h('button.primary', { on: { click: async () => { done = true; L.close(); const j = await api.post(confirmPath, { previewId }); if (!j.ok) toast(j.error, { err: true }); } } }, okText));
}
function installPackDialog() {
  const L = openLayer({ title: '安裝插件包（測試功能）', icon: 'plus' });
  const src = h('input', { type: 'text', placeholder: '本機資料夾路徑，或 https://… 的 Git 網址', spellcheck: false, style: { width: '100%' } });
  const branch = h('input', { type: 'text', placeholder: 'branch 或 tag（選填，只有 Git 來源用得到）', spellcheck: false, style: { width: '100%' } });
  const status = h('div.dim');
  const go = h('button.primary', { on: { click: async () => {
    go.disabled = true; status.replaceChildren(withIcon('loader-circle', '讀取並檢查內容…', 'spin'));
    try {
      const r = await jobResult(await api.post('/api/plugins/packs/preview', { source: src.value.trim(), branch: branch.value.trim() }));
      L.close(); confirmPack({ title: '確認安裝插件包', preview: r.preview, previewId: r.previewId, okText: '確認安裝', confirmPath: '/api/plugins/packs/install' });
    } catch (e) { status.replaceChildren(withIcon('triangle-alert', e.message, 'danger')); go.disabled = false; }
  } } }, '預覽');
  L.body.append(h('div', '來源'), src, h('div', { style: { marginTop: '8px' } }, 'branch／tag'), branch, h('div.dim', { style: { marginTop: '8px' } }, '包裡不能有 App 端程式、路由或資訊欄自訂畫面；格式見 docs/AI/plugin-packs.md。'), status);
  L.setFoot(h('button', { on: { click: () => L.close() } }, '取消'), go);
  setTimeout(() => src.focus(), 0);
}
async function updatePack(p) {
  toast(`下載「${p.name}」的新版…`);
  try {
    const r = await jobResult(await api.post('/api/plugins/packs/update', { id: p.id }));
    confirmPack({ title: `更新「${p.name}」`, preview: r.preview, diff: r.diff, previewId: r.previewId, okText: '確認更新', confirmPath: '/api/plugins/packs/update-confirm' });
  } catch (e) { toast(e.message, { err: true }); }
}
async function removePack(p) {
  if (!(await confirmBox(`會把 ~/.claude/cc-client/packs/${p.id} 整個資料夾送進系統回收區（可從回收區還原）${p.pack?.claude ? `，並執行 claude plugin uninstall ${p.id}@overworkbench-user` : ''}。`, { title: `移除「${p.name}」`, ok: '移除', danger: true }))) return;
  const j = await api.post('/api/plugins/packs/remove', { id: p.id });
  if (!j.ok) toast(j.error, { err: true });
}

// ── 找插件（Discover，T-011 R9）：搜尋 claude plugin list --available 的快取（伺服器端搜尋、一頁 50 筆），選 scope 安裝 ──
// marketplace 宣告了安裝指令時，伺服器回 needsConfirm（指令全文＋CLI 給的雜湊）→ 確認框 → 確認才帶同一個雜湊再送一次（D17）
function discoverCard() {
  const q = h('input', { type: 'search', placeholder: '搜尋插件名稱或說明（例如 security、figma）', spellcheck: false, style: { flex: 1 } });
  const scope = h('select', SCOPES.map(([v, t]) => h('option', { value: v }, t)));
  const projects = knownProjects(S.convs);
  const proj = h('select.hide', projects.length ? projects.map((p) => h('option', { value: p.dir }, `${p.name}（${p.dir}）`)) : [h('option', { value: '' }, '（沒有已知的專案）')]);
  scope.onchange = () => proj.classList.toggle('hide', scope.value === 'user');
  const info = h('div.dim'), list = h('div.disc-list'), pager = h('div.disc-pager');
  let page = 1, seq = 0;
  const load = async (fresh = false) => {
    const my = ++seq;
    info.replaceChildren(withIcon('loader-circle', fresh ? '重新讀取可安裝的插件（會執行 claude plugin list --available，約數秒到數十秒）…' : '搜尋中…', 'spin'));
    const r = await api.get(`/api/plugins/available?q=${encodeURIComponent(q.value.trim())}&page=${page}${fresh ? '&fresh=1' : ''}`);
    if (my !== seq) return;
    if (!r.ok) { info.replaceChildren(withIcon('triangle-alert', '讀取失敗：' + (r.error || ''), 'danger')); list.replaceChildren(); pager.replaceChildren(); return; }
    page = r.page;
    info.replaceChildren(`${pagerText(r)}　清單更新於 ${ago(r.at)}`);
    list.replaceChildren(...(r.items.length ? r.items.map(row) : [h('div.dim', '沒有符合的插件')]));
    const pages = Math.max(1, Math.ceil(r.total / r.pageSize));
    pager.replaceChildren(h('button', { disabled: page <= 1, on: { click: () => { page--; load(); } } }, '上一頁'), h('span.dim', `　${page}／${pages}　`), h('button', { disabled: page >= pages, on: { click: () => { page++; load(); } } }, '下一頁'));
  };
  const install = async (it, acceptCommand = '') => {
    const body = { id: it.id, scope: scope.value, projectPath: scope.value === 'user' ? '' : proj.value, ...(acceptCommand ? { acceptCommand } : {}) };
    try {
      const r = await jobResult(await api.post('/api/plugins/discover/install', body));
      if (r?.needsConfirm) { if (await confirmBox(confirmText(r), { title: '確認 marketplace 宣告的安裝指令', ok: '確認並安裝' })) return install(it, r.sha256); return; } // 取消＝不再呼叫 claude
      toast(`已安裝 ${it.name}　${r?.note || ''}`);
    } catch (e) { toast(e.message, { err: true }); }
  };
  // 元件明細（T-011 R11）：claude plugin details 解析出的元件與 token 數；解析不了就顯示原文
  const details = async (it, box) => {
    if (box.childNodes.length) { box.replaceChildren(); return; }
    box.replaceChildren(withIcon('loader-circle', '讀取明細（claude plugin details）…', 'spin'));
    const r = await api.get('/api/plugins/details?name=' + encodeURIComponent(it.id));
    if (!r.ok) { box.replaceChildren(withIcon('triangle-alert', '讀取失敗：' + (r.error || ''), 'danger')); return; }
    const v = detailsView(r.details);
    box.replaceChildren(...(v.raw !== undefined ? [h('pre.disc-raw', v.raw || '（沒有輸出）')]
      : [h('ul', v.lines.map((l) => h('li', l))), v.rows.length ? h('table.disc-tok', h('tr', h('th', '元件'), h('th', '固定（每個對話）'), h('th', '每次觸發')), v.rows.map((c) => h('tr', c.map((x) => h('td', x))))) : null].filter(Boolean)));
  };
  const row = (it) => {
    const box = h('div.disc-detail');
    return h('div.disc-item', h('div.ext-row.disc-row', { dataset: { id: it.id } },
      h('div.ext-main', h('b', it.name), h('span.dim', `　${it.marketplace}${it.version ? '　v' + it.version : ''}${it.installCount ? `　安裝 ${it.installCount}` : ''}`), it.description && h('div.dim.disc-desc', it.description)),
      h('button', { dataset: { op: 'details' }, on: { click: () => details(it, box) } }, withIcon('eye', '明細')),
      h('button', { dataset: { op: 'install' }, on: { click: () => install(it) } }, withIcon('download', '安裝'))), box);
  };
  let t = 0;
  q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { page = 1; load(); }, 200); });
  setTimeout(() => load(), 0);
  // Marketplaces（T-011 R10）：加入（owner/repo、網址或本機路徑）與移除；工作台自己的兩個不能移除
  const mks = h('div.disc-mk'), mkSrc = h('input', { type: 'text', placeholder: '加入 marketplace：owner/repo、網址或本機路徑', spellcheck: false, style: { flex: 1 } });
  const mkJob = async (path, body) => { try { const r = await jobResult(await api.post(path, body)); toast(r?.note || '完成'); loadMk(); page = 1; load(); } catch (e) { toast(e.message, { err: true }); } };
  const loadMk = async () => {
    const r = await api.get('/api/plugins/marketplaces');
    mks.replaceChildren(...(!r.ok ? [h('div.dim', '讀取失敗：' + (r.error || ''))] : r.list.map((m) => h('div.ext-row', { dataset: { mk: m.name } },
      h('div.ext-main', h('b', m.name), h('span.dim', `　${m.source}`)),
      m.own ? h('span.dim', '工作台自己的') : h('button.danger', { on: { click: async () => { if (await confirmBox(`會執行 claude plugin marketplace remove ${m.name}，從它裝的插件也會被移除。`, { title: `移除 marketplace「${m.name}」`, ok: '移除', danger: true })) mkJob('/api/plugins/marketplaces/remove', { name: m.name }); } } }, '移除')))));
  };
  setTimeout(() => loadMk(), 0);
  return h('div.plug.ext.discover', h('div.ph', h('span.pi', icon('search')), h('b', '找插件（測試功能）'),
      h('button', { style: { marginLeft: 'auto' }, on: { click: () => load(true) } }, withIcon('refresh-cw', '重新整理清單'))),
    h('div.pd', '從你已加入的 marketplace 搜尋可安裝的 Claude Code 插件。清單快取 24 小時；安裝只能在這台電腦上操作。'),
    h('div.plug-warn.disc-warn', withIcon('triangle-alert', '這些是第三方提供的插件，工作台只代為安裝，不保證能正常運作，也可能和工作台或其他插件衝突；裝之前請先看明細與來源。', 'warn')),
    h('div.disc-bar', q, scope, proj), info, list, pager,
    h('div', { style: { marginTop: '12px' } }, h('b', 'Marketplaces')), mks,
    h('div.disc-bar', mkSrc, h('button', { on: { click: () => { if (mkSrc.value.trim()) mkJob('/api/plugins/marketplaces/add', { source: mkSrc.value.trim() }); } } }, withIcon('plus', '加入'))));
}

// 使用者自己裝的 Claude Code 插件（非工作台自家）：代跑 claude plugin enable／disable／update／uninstall
async function externalPlugins({ fresh = false } = {}) {
  const list = h('div');
  const op = async (p, o) => {
    if (o === 'uninstall' && !(await confirmBox(`會執行 claude plugin uninstall ${p.id} --keep-data
（插件的資料目錄保留）。已開著的對話要重開才會套用。`, { title: `移除「${p.name}」`, ok: '移除', danger: true }))) return;
    const j = await api.post('/api/plugins/external', { id: p.id, scope: p.scope, projectPath: p.projectPath, op: o });
    if (!j.ok) toast(j.error, { err: true });
  };
  const row = (p) => h('div.ext-row', { class: p.enabled ? '' : 'off' },
    h('label.pt', { title: p.enabled ? '停用' : '啟用' }, chk(p.enabled, (v) => op(p, v ? 'enable' : 'disable'))),
    h('div.ext-main', h('b', p.name), h('span.dim', `　${p.marketplace}${p.version ? '　v' + p.version : ''}`),
      p.scope !== 'user' && h('div.dim', `${p.scope === 'project' ? '專案' : '本機'}範圍：${p.projectPath}`),
      p.mcp.length > 0 && h('div.dim', 'MCP：' + p.mcp.join('、'))),
    !p.skillsDir && h('button', { on: { click: () => op(p, 'update') } }, withIcon('refresh-cw', '更新')),
    !p.skillsDir && h('button.danger', { on: { click: () => op(p, 'uninstall') } }, '移除'));
  const r = await slowGet('/api/plugins/external', { fresh });
  if (r.aborted) return false;
  if (!r.ok) list.append(h('div.dim', '讀取失敗：' + (r.error || '')));
  else list.append(...(r.list.length ? r.list.map(row) : [h('div.dim', '沒有其他已安裝的插件')]));
  return h('div.plug.ext', h('div.ph', h('span.pi', icon('puzzle')), h('b', '其他 Claude Code 插件'),
      h('button', { style: { marginLeft: 'auto' }, on: { click: () => op({}, 'marketplace-update') } }, withIcon('refresh-cw', '更新全部 marketplace'))),
    h('div.pd', '你自己用 /plugin 裝的插件。開關、更新、移除都會改 Claude Code 設定，新開的對話才會套用。'), list);
}

function updateBox() {
  const box = h('div');
  let local = true; // GET /api/update 回報；遠端（手機）為 false
  const draw = (u) => {
    const mine = u.current ? [u.current.version || '?', u.mode === 'source' && (u.current.commit || '?')].filter(Boolean).join(' · ') : '?';
    let line;
    if (u.available && u.mode === 'packaged') line = withIcon('download', `有新版本 v${u.latest?.version || '?'}`, 'accent');
    else if (u.available) line = withIcon('download', `遠端有 ${u.behind} 個新提交`, 'accent');
    else if (u.behind && u.ahead) line = withIcon('triangle-alert', `與遠端分岔（本機超前 ${u.ahead}、落後 ${u.behind}），請自行處理`, 'warn');
    else if (u.ahead) line = withIcon('circle-check', `本機超前遠端 ${u.ahead} 個提交`, 'dim');
    else if (u.checkedAt && u.latest) line = withIcon('circle-check', '已是最新', 'ok');
    else line = h('span.dim', u.checkedAt ? '沒有可比對的結果' : '尚未檢查');
    const btn = h('button', { on: { click: async (ev) => {
      ev.currentTarget.disabled = true; ev.currentTarget.textContent = '檢查中…';
      const r = await api.post('/api/update/check');
      setUpdate(r.status); draw(r.status);
    } } }, '立即檢查');
    const skip = updateNotify(u) && h('button', { on: { click: async () => { await dismissUpdate(); draw(u); } } }, withIcon('x', '略過這版'));
    // 遠端裝置（手機）：伺服器不會替它在主機開瀏覽器，改成普通連結在手機上開；下載鈕不顯示
    const release = u.mode === 'packaged' && (!local
      ? u.url?.startsWith('https://github.com/') && h('a.rw-link', { href: u.url, target: '_blank', rel: 'noopener noreferrer' }, withIcon('link', '開啟 Release 頁面'))
      : h('button', { on: { click: async (ev) => {
      const r = await api.post('/api/update/open-release');
      if (!r.ok) { if (r.url) copyText(r.url); toast(r.url ? '無法開啟瀏覽器，網址已複製' : (r.error || '無法開啟'), { err: true }); }
    } } }, withIcon('download', '開啟 Release 頁面')));
    // 手動更新（不自動安裝）：用瀏覽器下載這個平台的安裝檔，使用者自己執行
    const exe = /\.exe$/i.test(u.download?.name || '');
    const download = local && u.mode === 'packaged' && u.available && u.download && h('button', { on: { click: async () => {
      const r = await api.post('/api/update/open-download');
      if (r.ok) toast(exe ? '已用瀏覽器開始下載，下載完先關閉工作台，再執行安裝檔即可更新' : '已用瀏覽器開始下載，解壓後用新版取代舊的 App');
      else { if (r.url) copyText(r.url); toast(r.url ? '無法開啟瀏覽器，下載網址已複製' : (r.error || '無法下載'), { err: true }); }
    } } }, withIcon('download', exe ? '下載安裝檔' : '下載新版'));
    box.replaceChildren(...[
      h('div', `${u.mode === 'source' ? '原始碼版' : '打包版'} · 目前 ${mine}${u.latest?.version ? ` · 遠端 ${u.latest.version}` : ''}`),
      h('div', line),
      u.error && h('div.danger', withIcon('circle-x', u.error, 'danger')),
      u.checkedAt && h('div.dim', `上次檢查：${ago(u.checkedAt)}`),
      u.items?.length ? h('ul', { style: { margin: '4px 0', paddingLeft: '18px' } }, u.items.map((t) => h('li', t))) : null,
      h('div', { style: { display: 'flex', gap: '8px', marginTop: '4px' } }, [btn, download, release, skip].filter(Boolean)),
    ].filter(Boolean));
  };
  draw({ mode: 'source', behind: 0, ahead: 0, items: [] });
  api.get('/api/update').then((r) => { local = r.local !== false; setUpdate(r.status); draw(r.status); });
  return box;
}

async function about(b) {
  const a = await api.get('/api/about');
  b.append(
    row('版本', `v2 · ${a.version} · ${a.commit || '?'}（${a.date || ''}，${a.branch || ''}）`),
    row('嵌入終端', a.pty ? withIcon('circle-check', '@lydell/node-pty', 'ok') : withIcon('circle-x', '不可用（退化為外部終端）', 'danger')),
    row('程式位置', a.appRoot),
    row('更新', updateBox(), keyHint('原始碼版：git pull 後，只改到 web 按 Ctrl+R；改到 server／core 要完全關閉再重開。')),
    row('自動檢查更新', chk(S.settings.updateCheck, (v) => save({ updateCheck: v })), '開啟時啟動即檢查、之後每 5 分鐘一次，有新版會在設定入口顯示小點；關閉後仍可按「立即檢查」。'),
    ...(plug.on('feedback.about-feedback') ? [row('意見回報（測試功能）', h('button', { on: { click: () => openFeedback() } }, withIcon('bug', '回報問題／提供意見')))] : []),
    ...(a.donate?.length ? [row('贊助', a.donate.map((d) => h('button', { on: { click: async () => {
      const r = await api.post('/api/donate/open', { id: d.id });
      if (!r.ok) return toast(r.error, { err: true });
      if (!r.opened) { copyText(r.url); toast('開不了瀏覽器，網址已複製'); }
    } } }, d.label)), '完全自願，不影響任何功能；款項由各平台處理，App 不經手。' + (a.donate.length > 1 ? '台灣的 PayPal 帳戶之間不能互相付款，在台灣請用第一顆。' : ''))] : []), // brand-ok(PayPal)：贊助說明引用
    row('快捷鍵', h('div.dim', { style: { lineHeight: '1.9' } }, keyHint('Ctrl+K 萬用面板　Ctrl+Shift+N 新對話　Ctrl+Shift+W 關分頁　Ctrl+Tab 切分頁　Ctrl+Shift+B 側欄　Ctrl+Shift+I 資訊欄　Ctrl+Shift+L 知識庫'))),
  );
}
