// setform.js — 設定頁表單的小零件（#120 起 Agent 頁與帳號區用）：說明收進 info 提示 的一列（irow）、下拉、勾選、改了即存。
// 與 settings.js 裡舊的 row(k, v, d) 不同：沒有常駐說明行（spec R15、AC11.8），說明一律放在名稱旁的 info 提示。
import { h, toast, icon } from '../util.js';
import { saveSettings } from '../store.js';
import { infoTip } from './infotip.js';

export const save = async (patch) => { const r = await saveSettings(patch); if (r.ok) toast('已儲存', { ms: 1200 }); else toast(r.error || '儲存失敗', { err: true }); return r; };
export const irow = (k, v, tip) => h('div.set-row', h('div.k', k, tip ? infoTip(tip, `${k}的說明`) : null), h('div.v', v));
export const sel = (opts, val, on) => { const s = h('select', opts.map(([v, t]) => h('option', { value: v }, t))); s.value = val; if (s.value !== val) { s.append(h('option', { value: val }, val)); s.value = val; } s.onchange = () => on(s.value); return s; };
export const chk = (val, on) => { const c = h('input', { type: 'checkbox', checked: !!val }); c.onchange = () => on(c.checked); return c; };
// 警告框：只在真的有問題時出現（不是說明，R16）
export const warnBox = (text) => h('div.ag-warn', { role: 'status' }, icon('triangle-alert', 'warn'), h('span', text));
