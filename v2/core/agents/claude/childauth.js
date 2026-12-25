// 對話裡的 claude 自己再跑 claude（Bash／PowerShell 工具、hook、claude -p）時的登入方式（CC-126）。
// 問題：Claude Code 會把 CLAUDE_CODE_OAUTH_TOKEN 從它開的所有子行程環境刪掉（2.1.x 的 subprocess scrub），
// 子行程裡的 claude 只剩 /login 那份憑證，過期就要求 claude auth login——即使分頁本身用的是長效 token。
// 做法：分頁選定 token／key 時，PTY 環境多兩樣（都不是金鑰）：
// - PATH 最前面放轉接資料夾（DATA_DIR/bin）：裡面的 claude（Windows 另有 claude.cmd）呼叫 childauth-run.mjs，再轉給真的 claude；
// - CC_WB_CLAUDE_AUTH＝要依序嘗試的方式（分頁選的那個先，另一種有存的接後）。
// 轉接程式照順序讀系統憑證庫，讀到就只放進真的 claude 的環境；子行程環境裡本來就有憑證變數＝不動（呼叫端指定的優先）；
// 都讀不到＝原樣執行（退回 /login）。金鑰不寫檔、不上命令列；轉接檔只有指令路徑。未指定＝不裝轉接（零差異）；選 account＝不裝，但拿掉繼承來的提示（CC-128）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATA_DIR } from '../../paths.js';

export const HINT_VAR = 'CC_WB_CLAUDE_AUTH';
export const SHIM_DIR = path.join(DATA_DIR, 'bin');
export const RUN_SCRIPT = fileURLToPath(new URL('./childauth-run.mjs', import.meta.url));
// 選定方式 → 帶入的變數（＝adapter AUTH.methods 的 set）；AUTH_VARS＝AUTH.vars。claude-childauth.test.js 守兩份一致
export const METHOD_VARS = Object.freeze({ token: 'CLAUDE_CODE_OAUTH_TOKEN', key: 'ANTHROPIC_API_KEY' });
export const AUTH_VARS = Object.freeze(['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN']);

/** 嘗試順序：分頁選定的（token／key）先，另一種在設定裡有存的接後；account 或未指定＝[]（不裝轉接） */
export function childOrder(se) {
  const a = se?.agents?.claude || {};
  const m = a.authMethod;
  if (!METHOD_VARS[m]) return [];
  const other = m === 'token' ? 'key' : 'token';
  return a.creds?.[other] ? [m, other] : [m];
}

const isNodeScript = (p) => /\.(c|m)?js$/i.test(p);
const fwd = (p) => p.replace(/\\/g, '/');
const sq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const cmdq = (s) => `"${String(s).replace(/%/g, '%%')}"`;

/** 轉接檔的內容（純函式）：{ 檔名: 內容 }。real＝真的 claude；node＝跑 RUN_SCRIPT 的執行檔（Electron 時帶 ELECTRON_RUN_AS_NODE） */
export function shimFiles({ real, node = process.execPath, electron = !!process.versions.electron, script = RUN_SCRIPT, platform = process.platform }) {
  const sh = (n, s, r) => `#!/bin/sh\n# 工作台的 claude 轉接（CC-126）：補上分頁選定的登入方式再執行真的 claude\n${electron ? 'ELECTRON_RUN_AS_NODE=1 ' : ''}exec ${sq(n)} ${sq(s)} ${sq(r)} "$@"\n`;
  if (platform !== 'win32') return { claude: sh(node, script, real) };
  return {
    // Git Bash 找的是沒有副檔名的 claude；路徑一律用正斜線
    claude: sh(fwd(node), fwd(script), fwd(real)),
    'claude.cmd': `@echo off\r\nrem 工作台的 claude 轉接（CC-126）\r\nsetlocal\r\n${electron ? 'set ELECTRON_RUN_AS_NODE=1\r\n' : ''}${cmdq(node)} ${cmdq(script)} ${cmdq(real)} %*\r\nexit /b %ERRORLEVEL%\r\n`,
  };
}

/** 寫轉接檔（內容沒變就不寫）；失敗回 null（不擋開分頁） */
export function ensureShim(files, dir = SHIM_DIR) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    for (const [name, text] of Object.entries(files)) {
      const f = path.join(dir, name);
      let cur = null; try { cur = fs.readFileSync(f, 'utf8'); } catch { /* 還沒有 */ }
      if (cur !== text) fs.writeFileSync(f, text, { mode: 0o755 });
      if (!name.includes('.')) try { fs.chmodSync(f, 0o755); } catch { /* Windows 不看 */ }
    }
    return dir;
  } catch { return null; }
}

const keyOf = (env, name, platform) => Object.keys(env).find((k) => (platform === 'win32' ? k.toUpperCase() === name : k === name));

/**
 * 分頁環境加上轉接（PATH 最前面＋CC_WB_CLAUDE_AUTH）。order 空、找不到真的 claude、寫不了轉接檔＝不裝：
 * 拿掉繼承來的 CC_WB_CLAUDE_AUTH（工作台分頁裡再開的工作台，CC-128；分頁自己選的方式說了算），沒有就回同一個 env。
 * real：真的 claude 的路徑（呼叫端給 adapter 的 bin()）；不是絕對路徑（PATH 上找不到）就不裝，免得轉接找到自己
 */
export function childAuthEnv(env, order, { real, dir = SHIM_DIR, platform = process.platform, node, electron } = {}) {
  const bare = () => { const k = keyOf(env, HINT_VAR, platform); if (!k) return env; const out = { ...env }; delete out[k]; return out; };
  if (!order || !order.length || !real || !path.isAbsolute(real)) return bare();
  const at = ensureShim(shimFiles({ real, platform, ...(node ? { node } : {}), ...(electron !== undefined ? { electron } : {}) }), dir);
  if (!at) return bare();
  const out = { ...env };
  const pk = keyOf(out, 'PATH', platform) || 'PATH';
  const sep = platform === 'win32' ? ';' : ':';
  const same = (p) => (platform === 'win32' ? p.toLowerCase() === at.toLowerCase() : p === at);
  out[pk] = [at, ...String(out[pk] || '').split(sep).filter((p) => p && !same(p))].join(sep);
  out[HINT_VAR] = order.join(',');
  return out;
}

/**
 * 轉接程式用：真的 claude 要用的環境。拿掉 ELECTRON_RUN_AS_NODE（真的 claude 是 node 腳本時保留）；
 * 已有任一憑證變數或沒有提示＝不讀憑證庫；否則照提示順序讀，第一個讀到的帶進去。PATH 與提示保留（巢狀的 claude 也照樣補）
 */
export async function resolveChildEnv(env, { real = '', keystore, platform = process.platform } = {}) {
  const out = { ...env };
  if (!isNodeScript(real)) delete out.ELECTRON_RUN_AS_NODE;
  const order = String(out[HINT_VAR] || '').split(',').filter((m) => METHOD_VARS[m]);
  if (!order.length || AUTH_VARS.some((k) => { const x = keyOf(out, k, platform); return x && out[x]; })) return out;
  const ks = keystore || await import('../../keystore.js');
  for (const m of order) {
    let v = null;
    try { v = await ks.get(`claude:${m}`); } catch { v = null; } // 鎖住、不可用、逾時：換下一種
    if (v) return { ...out, [METHOD_VARS[m]]: v };
  }
  return out;
}
