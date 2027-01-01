// worktasks.js — 工作區首頁與任務頁共用的資料層（T-041）：選中目錄、依目錄與來源（盤點 triage、需求 specs）快取、可見才抓。
// 每個目錄、每個來源有四種狀態 absent／loading／fresh／stale；只有 absent／stale 且可見判準（app.js 注入）為真才發 GET，
// 成功或失敗都寫成 fresh。資料寫進快取後才發 bus 'worktasks'；ensure 本身絕不同步 emit。唯讀：只打 GET，沒有計時器。
import { api, bus } from '../api.js';
import { plug, dirKey } from '../store.js';

const TRIAGE_GATE = 'handoff.triage-btn'; // handoff 關閉或作用中 agent 不是 claude（codex）時為 false
const SPEC_GATE = 'spec.spec-btn';
const SOURCES = ['triage', 'specs'];
const gateOpen = (src) => (src === 'triage' ? plug.on(TRIAGE_GATE) : plug.on(SPEC_GATE));

let selected = '';
let probe = () => false; // 可見判準：app.js boot 時注入一次
let convsDone = false;
const cache = new Map(); // dirKey → { dir, triage: entry, specs: entry }
const blank = () => ({ st: 'absent', seq: 0, data: null, job: null });

export const getSelected = () => selected;
export const setSelected = (dir) => { selected = String(dir || ''); };
export const clearSelected = () => { selected = ''; };
export const setVisibleProbe = (fn) => { probe = typeof fn === 'function' ? fn : () => false; };
export const convsLoaded = () => convsDone;
export const markConvsLoaded = () => { convsDone = true; };

function slot(dir) {
  const k = dirKey(dir);
  if (!cache.has(k)) cache.set(k, { dir, triage: blank(), specs: blank() });
  return cache.get(k);
}

const triageData = (r) => {
  const res = r.result || null;
  return { loaded: true, error: false, pending: res?.ai?.status === 'pending' || !!r.job, at: res?.at ?? null, status: res?.ai?.status ?? null, items: Array.isArray(res?.ai?.order) ? res.ai.order : [] };
};
const EMPTY = { triage: { loaded: false, error: false, pending: false, at: null, status: null, items: [] }, specs: { loaded: false, error: false, items: [] } };
const FAILED = { triage: { ...EMPTY.triage, loaded: true, error: true }, specs: { ...EMPTY.specs, loaded: true, error: true } };

async function fetchSource(ent, src, dir) {
  const my = ++ent[src].seq; ent[src].st = 'loading';
  let r = null;
  try {
    r = await api.get(src === 'triage' ? '/api/issues/triage?dir=' + encodeURIComponent(dir) : '/api/spec/runs?drift=0');
  } catch { /* 連不到伺服器：當作失敗、也寫成 fresh，不重試 */ }
  const e = ent[src];
  if (my !== e.seq) return; // 較晚發出的請求已接手：舊回應不寫快取、不 emit
  const ok = !!(r && r.ok);
  if (src === 'triage') { e.data = ok ? triageData(r) : { ...FAILED.triage }; e.job = ok ? r.job?.id ?? null : null; }
  else {
    const k = dirKey(dir);
    e.data = ok ? { loaded: true, error: false, items: (Array.isArray(r.runs) ? r.runs : []).filter((x) => dirKey(x?.project) === k) } : { ...FAILED.specs };
  }
  e.st = 'fresh';
  bus.emit('worktasks', { dir });
}

/** 該目錄還沒抓或已失效、而且現在看得到才發 GET；loading／fresh 一律直接 return。 */
export function ensure(dir) {
  if (!dir) return;
  let ent = null;
  for (const src of SOURCES) {
    if (!gateOpen(src)) continue; // 閘控關閉：不發 GET、不寫快取、不 emit
    if (!probe()) return;
    ent ||= slot(dir);
    const st = ent[src].st;
    if (st === 'absent' || st === 'stale') fetchSource(ent, src, ent.dir);
  }
}

function markStale(ent, src) {
  const e = ent[src];
  if (e.st === 'absent' || !gateOpen(src)) return;
  e.st = 'stale';
  if (probe()) fetchSource(ent, src, ent.dir);
}

export function invalidate(dir) {
  const ent = cache.get(dirKey(dir));
  if (ent) for (const src of SOURCES) markStale(ent, src);
}

export function peek(dir) {
  const ent = cache.get(dirKey(dir));
  const pick = (src) => {
    if (!gateOpen(src)) return { ...FAILED[src], loaded: false };
    return ent?.[src].data ? ent[src].data : EMPTY[src];
  };
  return { triage: pick('triage'), specs: pick('specs') };
}

// 盤點 job 的目錄：伺服器的 job 公開欄位只有 label／result；有 dir／cwd／result.dir 就直接用，沒有就拿 label 尾端的專案名比對
const norm = (d) => dirKey(d);
function jobDirs(job) {
  const direct = [job?.dir, job?.cwd, job?.result?.dir].filter(Boolean).map(norm);
  if (direct.length) return direct;
  const name = String(job?.label || '').split(/[：:]/).pop().trim().toLowerCase();
  if (!name) return [];
  return [...cache.values()].filter((e) => norm(e.dir).split('\\').pop() === name).map((e) => norm(e.dir));
}

// 監聽寫在模組頂層（不在任何函式內，載入一次就一份）
bus.on('ws:job', ({ job }) => {
  if (!job || job.status === 'running') return;
  for (const [k, ent] of cache) {
    const mine = ent.triage.job && job.id === ent.triage.job;
    if (mine || (job.kind === 'triage' && jobDirs(job).includes(k))) markStale(ent, 'triage');
  }
});
bus.on('ws:changed', (m) => {
  if (m?.what !== 'issues') return;
  for (const ent of cache.values()) for (const src of SOURCES) markStale(ent, src);
});
bus.on('active', () => clearSelected()); // 切換作用中分頁：清掉選中的目錄
