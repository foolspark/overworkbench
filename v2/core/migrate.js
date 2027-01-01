// 首次啟動匯入舊版 prefs.json / tips.json（只讀來源、不改舊檔、可重跑）。
// 對話檔不在這裡搬：舊版 archive/ 原樣可讀；trash/ 由 conversations.absorbTrash() 收進歸檔。
import fsp from 'node:fs/promises';
import { LEGACY_PREFS, TIPS_FILE } from './paths.js';
import { settings, state, normalizeAction, MAX_PINS } from './settings.js';
import { BUILTIN_ACTIONS } from './actions.js';
import * as agents from './agents/index.js';

const readJson = async (f) => { try { return JSON.parse(await fsp.readFile(f, 'utf8')); } catch { return null; } };
// 舊版只存使用者明確改過的鍵，存在才搬
const SETTING_MAP = { theme: 'theme', uiScale: 'uiScale', fontScale: 'fontScale', termFont: 'termFont', termFontSize: 'termFontSize', termScrollback: 'termScrollback', termCursorBlink: 'termCursorBlink', contextWindow: 'contextWindow', openMode: 'openMode', confirmDelete: 'confirmDelete' };
// 舊版的對話模型／思考強度／AI 工具模型 → settings.agents.claude（#79、#116；v2 舊設定檔的 newConvModel／newConvEffort／toolModel 由 normalizeSettings 自己搬）
const AGENT_PREF_MAP = [['newConvModel', 'model'], ['newConvEffort', 'effort'], ['model', 'toolModel']];

// 新的內建動作要出現在「已經存過釘選」的動作列上（沒存過的 agent 用 adapter 的 defaultPins，本來就有）：
// 每個 id 只補一次，接在該 agent 現有釘選的最後；補過記在 state.pinsAdded，使用者之後拿掉就不再補回。
// 釘選已滿（MAX_PINS）的 agent 不擠（存檔會截掉），那個 id 就不記已補，下次啟動再試。
export const NEW_PINS = ['b-terminal', 'b-relay'];
export function applyNewPins(s, ids = NEW_PINS) {
  const todo = ids.filter((id) => !s.pinsAdded.includes(id));
  if (!todo.length) return false;
  let changed = false;
  for (const id of todo) {
    let fits = true;
    for (const pins of Object.values(s.pinsByAgent)) {
      if (pins.includes(id)) continue;
      if (pins.length < MAX_PINS) { pins.push(id); changed = true; } else fits = false;
    }
    if (fits) { s.pinsAdded.push(id); changed = true; }
  }
  return changed;
}
export async function addNewPins() {
  const st = await state.get();
  if (NEW_PINS.every((id) => st.pinsAdded.includes(id))) return;
  await state.update((s) => { applyNewPins(s); });
}

export async function migrateV1({ force = false } = {}) {
  const st = await state.get();
  if (st.migratedV1 && !force) return { skipped: true };
  const prefs = (await readJson(LEGACY_PREFS)) || {};
  const tips = (await readJson(TIPS_FILE)) || {};
  // 與內建動作同名／同內容的舊模板不搬，避免重複
  const cmds = agents.get('claude').tui.commands; // 舊版只有 claude；canonical 的內建動作用它的指令文字比
  const builtinTexts = new Set(BUILTIN_ACTIONS.map((a) => a.text || cmds[a.cmd]).filter(Boolean).map((t) => t.trim()));
  const builtinNames = new Set([...BUILTIN_ACTIONS.map((a) => a.name), '繼續上次工作']);
  const imported = [];
  for (const t of Array.isArray(prefs.templates) ? prefs.templates : []) {
    if (!t || builtinTexts.has(String(t.prompt || '').trim()) || builtinNames.has(String(t.name || '').trim())) continue;
    imported.push(normalizeAction({ id: 'v1t-' + hash(t.name + t.prompt), name: t.name, text: t.prompt, group: '模板' }));
  }
  for (const t of Array.isArray(tips.tips) ? tips.tips : []) {
    if (!t || !t.copy) continue;
    imported.push(normalizeAction({ id: 'v1tip-' + (t.id || hash(t.copy)), name: t.when || t.copy, text: t.copy, desc: t.note || '', group: '小技巧' + (t.cat ? '·' + t.cat : '') }));
  }
  await state.update((s) => {
    const have = new Set(s.actions.map((a) => a.id));
    for (const a of imported) if (a && !have.has(a.id)) s.actions.push(a);
    if (!s.favCwds.length && Array.isArray(prefs.favCwds)) s.favCwds = prefs.favCwds;
    if (!s.lastCwd && prefs.lastCwd) s.lastCwd = prefs.lastCwd;
    s.migratedV1 = true;
  });
  await settings.update((s) => {
    for (const [k, v] of Object.entries(SETTING_MAP)) if (prefs[k] !== undefined) s[v] = prefs[k];
    for (const [k, f] of AGENT_PREF_MAP) if (prefs[k] !== undefined) s.agents.claude[f] = prefs[k]; // 舊版只有 claude（#79）
  });
  return { actions: imported.filter(Boolean).length };
}

function hash(s) { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) | 0; return (h >>> 0).toString(36); }
