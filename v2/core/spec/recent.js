// v2/core/spec/recent.js — 最近專案與釘選專案（T-008）：回傳要給 store.setPrefs 的 patch。需求規格與需求問答共用。
// 比對一律 path.resolve(d).toLowerCase()（和 features/handoff/server/issues.js 的 knownDirs 一樣）。pinnedProjects 是獨立欄位、不算進 8 筆上限。
import path from 'node:path';

export const LIMIT = 8;
const key = (d) => path.resolve(String(d)).toLowerCase();
const list = (a) => (Array.isArray(a) ? a : []);
const lists = (p) => ({ recent: list(p?.recentProjects), pinned: list(p?.pinnedProjects) });
const bad = (message) => Object.assign(new Error(message), { status: 400 });
const without = (a, k) => a.filter((x) => key(x) !== k);
// pin／remove／unpin 只接受已經在任一清單裡的 dir（pinnedProjects 會進 knownDirs 白名單，不能任意加路徑）
function known(p, dir) {
  const { recent, pinned } = lists(p), k = key(dir);
  const hit = pinned.find((x) => key(x) === k) ?? recent.find((x) => key(x) === k);
  if (hit === undefined) throw bad('這個專案不在最近或釘選清單裡');
  return { recent, pinned, k, hit };
}

// 送出 run 時：放最前、去重、最多 8 筆；已釘選的不加進最近清單
export function touch(p, dir) {
  const { recent, pinned } = lists(p), k = key(dir);
  if (pinned.some((x) => key(x) === k)) return { recentProjects: recent };
  return { recentProjects: [dir, ...without(recent, k)].slice(0, LIMIT) };
}
// 從清單移除：兩個清單裡正規化後相符的都拿掉
export function remove(p, dir) {
  const { recent, pinned, k } = known(p, dir);
  return { recentProjects: without(recent, k), pinnedProjects: without(pinned, k) };
}
// 釘選：接在釘選清單尾端（照釘選先後），從最近清單拿掉
export function pin(p, dir) {
  const { recent, pinned, k, hit } = known(p, dir);
  if (pinned.some((x) => key(x) === k)) return { recentProjects: recent, pinnedProjects: pinned };
  return { recentProjects: without(recent, k), pinnedProjects: [...pinned, hit] };
}
// 取消釘選：放回最近清單最前面，維持上限；沒釘選（只在最近清單）的不動（GAP-10）
export function unpin(p, dir) {
  const { recent, pinned, k, hit } = known(p, dir);
  if (!pinned.some((x) => key(x) === k)) return { recentProjects: recent, pinnedProjects: pinned };
  return { recentProjects: [hit, ...without(recent, k)].slice(0, LIMIT), pinnedProjects: without(pinned, k) };
}

const ACTIONS = { remove, pin, unpin };
// POST …/prefs/recent 的 body：{ dir, action }；不合法一律 400
export function act(p, { dir, action } = {}) {
  if (!Object.hasOwn(ACTIONS, action)) throw bad('不支援的動作');
  if (typeof dir !== 'string' || !dir) throw bad('缺少專案路徑');
  return ACTIONS[action](p, dir);
}
