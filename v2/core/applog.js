// v2/core/applog.js — 日誌檔（CC-65 改良 3）：console.warn／error 照舊印出，另外非同步寫進 cc-client/logs/app.log。
// 打包後的 App 看不到主控台；意見回報可以勾選附上最近幾百行。寫入前一律遮罩（家目錄、使用者名稱、token、金鑰：安全底線第 4 條）。
// 寫檔排隊依序做、失敗就丟掉這一筆，絕不影響呼叫端；超過 maxBytes 輪替成 app.1.log、app.2.log，最多 3 份。
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { inspect } from 'node:util';
import { DATA_DIR } from './paths.js';
import { scrub } from './feedback.js';

export const LOG_DIR = path.join(DATA_DIR, 'logs');
const MASK = '[已遮蔽]';
// 常見的金鑰與 token 寫法：網址參數、工作台的 x-cc-token、Bearer、Anthropic／OpenAI、GitHub、Google
const PATTERNS = [
  [/([?&]token=)[^&\s"']+/gi, `$1${MASK}`],
  [/(x-cc-token["']?\s*[:=]\s*["']?)[^\s,"'}]+/gi, `$1${MASK}`],
  [/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, `$1${MASK}`],
  [/\bsk-[A-Za-z0-9_-]{16,}/g, MASK],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, MASK],
  [/\bAIza[A-Za-z0-9_-]{30,}/g, MASK],
];
const fmt = (a) => (typeof a === 'string' ? a : a instanceof Error ? (a.stack || `${a.name}: ${a.message}`).split('\n')[0] : inspect(a, { depth: 2, breakLength: Infinity }));

export function createAppLog({ dir = LOG_DIR, maxBytes = 1024 * 1024, keep = 3, home = os.homedir(), user } = {}) {
  const file = path.join(dir, 'app.log');
  const secrets = new Set();
  let chain = Promise.resolve(), ready = null, installed = false;
  const mask = (s) => {
    let t = String(s);
    for (const v of secrets) t = t.split(v).join(MASK);
    for (const [re, to] of PATTERNS) t = t.replace(re, to);
    return scrub(t, { home, ...(user !== undefined ? { user } : {}) });
  };
  const rotate = async () => {
    for (let i = keep - 1; i >= 1; i--) {
      const from = i === 1 ? file : path.join(dir, `app.${i - 1}.log`);
      await fsp.rename(from, path.join(dir, `app.${i}.log`)).catch(() => {});
    }
  };
  const append = async (line) => {
    ready ||= fsp.mkdir(dir, { recursive: true });
    await ready;
    const size = await fsp.stat(file).then((s) => s.size, () => 0);
    if (size && size + Buffer.byteLength(line) > maxBytes) await rotate();
    await fsp.appendFile(file, line, 'utf8');
  };
  const write = (level, ...args) => {
    const msg = mask(args.map(fmt).join(' ')).replace(/\r?\n/g, ' ⏎ ');
    const line = `${new Date().toISOString()} ${level} ${msg}\n`;
    chain = chain.then(() => append(line)).catch(() => { ready = null; }); // 寫不進去就丟掉這一筆
  };
  return {
    file, write, mask,
    addSecret: (v) => { if (typeof v === 'string' && v.length >= 8) secrets.add(v); },
    flush: () => chain,
    // 包住 console.warn／error：照舊印出，另外寫一份；同一個 console 只包一次
    install(con = console) {
      if (installed || con.__ccAppLog) return;
      installed = true; con.__ccAppLog = true;
      for (const [k, level] of [['warn', 'WARN'], ['error', 'ERROR']]) {
        const orig = con[k].bind(con);
        con[k] = (...a) => { orig(...a); try { write(level, ...a); } catch { /* 日誌壞了也不影響印出 */ } };
      }
    },
    // 最近幾行（給意見回報）：先讀 app.1.log 再讀 app.log；讀不到就回空陣列
    async tail({ lines = 200 } = {}) {
      await chain;
      const parts = await Promise.all([path.join(dir, 'app.1.log'), file].map((f) => fsp.readFile(f, 'utf8').catch(() => '')));
      return parts.join('').split('\n').filter(Boolean).slice(-lines);
    },
  };
}

// App 共用的那一份（伺服器啟動時 install）
export const appLog = createAppLog();
