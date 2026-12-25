// codex 的模型清單（T-002 #130；改寫 spec D10：codex 有清單來源就用它，不硬編碼模型名）。
// 來源依序：$CODEX_HOME/models_cache.json（codex 自己定期更新的目錄快取，讀檔即可、不必執行 codex）→
// `codex debug models`（同一份目錄的 JSON；debug 子指令可能隨版本變動，只當退路）。都拿不到＝空清單（前端退回「CLI 預設」）。
// 唯讀：只讀 models_cache.json，不寫 CODEX_HOME。呼叫端負責「codex 沒啟用就不呼叫」。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { runTree, createFlights, queryTimeout } from '../../cliquery.js';
import { cliCommand } from '../acctkit.js';

export const DEBUG_MODELS_ARGS = Object.freeze(['debug', 'models']);

/**
 * codex 模型目錄（models_cache.json 或 `codex debug models` 的輸出）→ 清單（純函式）。
 * 只取 visibility 為 list 的（codex 的 /model 選單同一條規則）、依 priority 由小到大；認不出來的形狀回 []。
 * @returns {{ value: string, name: string, desc: string, efforts: string[] }[]}
 */
export function parseCatalog(j) {
  const ms = Array.isArray(j?.models) ? j.models : [];
  return ms
    .filter((m) => m && typeof m.slug === 'string' && m.slug && m.visibility === 'list')
    .map((m, i) => ({ m, i, p: Number.isFinite(m.priority) ? m.priority : Infinity }))
    .sort((a, b) => a.p - b.p || a.i - b.i)
    .map(({ m }) => ({
      value: m.slug,
      name: typeof m.display_name === 'string' && m.display_name ? m.display_name : m.slug,
      desc: typeof m.description === 'string' ? m.description : '',
      efforts: (Array.isArray(m.supported_reasoning_levels) ? m.supported_reasoning_levels : []).map((l) => l?.effort).filter((e) => typeof e === 'string' && e),
    }));
}

const homeOf = (env) => env?.CODEX_HOME || process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
const readCache = (env) => { try { return parseCatalog(JSON.parse(fs.readFileSync(path.join(homeOf(env), 'models_cache.json'), 'utf8'))); } catch { return []; } };

const flights = createFlights();
/**
 * 模型清單：先讀快取檔，沒有才跑 `codex debug models`（同一支指令、同一個 CODEX_HOME 進行中共用一份）。失敗一律回 []、不丟錯。
 * @param {{ bin?: string|null, env?: Record<string,string>, signal?: AbortSignal, timeout?: number }} o
 */
export async function models({ bin, env = process.env, signal, timeout } = {}) {
  const cached = readCache(env);
  if (cached.length || !bin) return cached;
  const key = JSON.stringify([bin, homeOf(env)]);
  try {
    return await flights.get(key, async (sig) => {
      const c = cliCommand(bin, [...DEBUG_MODELS_ARGS]);
      if (!c) return [];
      const r = await runTree(c.cmd, c.argv, { env, signal: sig, timeout: timeout || queryTimeout(), verbatim: c.verbatim });
      if (r.code !== 0) return [];
      try { return parseCatalog(JSON.parse(r.out)); } catch { return []; }
    }, { signal });
  } catch { return []; }
}
