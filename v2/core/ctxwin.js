// v2/core/ctxwin.js — 偵測每筆對話的 context 上限（🧠 用量的分母）。
// claude 只在 statusline 輸入裡給 context_window_size（jsonl 的 model 沒有 [1m] 標記），所以 App 開 claude 時
// 用 --settings 掛上 statusline-relay.cjs：記下上限，同時轉交使用者原本的 statusline（只影響 App 開的 claude，不改使用者設定）。
// 分母三層：claude 回報 → 用量已超過設定值就當 1M → 設定值。
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATA_DIR } from './paths.js';

export const CTX_DIR = path.join(DATA_DIR, 'ctx');
const RELAY = fileURLToPath(new URL('./statusline-relay.cjs', import.meta.url));
const BIG = 1000000;
const KEEP_MS = 30 * 86400000;
const fwd = (p) => p.replace(/\\/g, '/'); // statusline 在 Git Bash 跑：雙引號內的反斜線不可靠

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

// 使用者在這個 cwd 實際生效的 statusLine：local > project > user（claude 的優先序）
export function userStatusLine(cwd, home = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')) {
  const files = [];
  if (cwd) files.push(path.join(cwd, '.claude', 'settings.local.json'), path.join(cwd, '.claude', 'settings.json'));
  files.push(path.join(home, 'settings.json'));
  for (const f of files) { const s = readJson(f); if (s && s.statusLine && s.statusLine.command) return s.statusLine; }
  return null;
}

// 給 claude 的額外參數：['--settings', json]
export function relayArgs(cwd, { dir = CTX_DIR, home } = {}) {
  const orig = userStatusLine(cwd, home);
  const b64 = orig ? Buffer.from(String(orig.command), 'utf8').toString('base64') : '';
  const command = `node "${fwd(RELAY)}" "${fwd(dir)}"${b64 ? ' ' + b64 : ''}`;
  return ['--settings', JSON.stringify({ statusLine: { ...(orig || {}), type: 'command', command } })];
}

// claude 回報過的上限（沒有＝null）
export async function reportedSize(sessionId, dir = CTX_DIR) {
  if (!/^[\w-]+$/.test(String(sessionId))) return null;
  try { const r = JSON.parse(await fsp.readFile(path.join(dir, sessionId + '.json'), 'utf8')); return r.size > 0 ? r.size : null; } catch { return null; }
}

// 分母與來源：claude（claude 回報）／guess（用量超過設定值）／setting（設定值）
export async function contextWindowOf(sessionId, tokens, setting, dir = CTX_DIR) {
  const size = await reportedSize(sessionId, dir);
  if (size) return { contextWindow: size, windowSource: 'claude' };
  if (tokens > setting && setting < BIG) return { contextWindow: BIG, windowSource: 'guess' };
  return { contextWindow: setting, windowSource: 'setting' };
}

// 啟動時清掉 30 天沒更新的記錄（每筆對話一個小檔）
export async function pruneCtx(dir = CTX_DIR) {
  let names; try { names = await fsp.readdir(dir); } catch { return; }
  const now = Date.now();
  for (const n of names) {
    const f = path.join(dir, n);
    try { if (now - (await fsp.stat(f)).mtimeMs > KEEP_MS) await fsp.unlink(f); } catch { /* */ }
  }
}
