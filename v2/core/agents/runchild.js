// 背景工作 runner 共用的子行程骨架（#125）：claude／codex／gemini 的 runner 只留 argv、輸出解析與錯誤文字。
// spawn 經 core/cliquery.js 的 spawnTracked（POSIX 自成 process group，App 結束時一併收掉）；取消、逾時 killTree 整組終止、
// 放掉 pipe、立刻回錯（不等 close）；已取消／逾時之後才來的 close 不再解析。stdin 一次寫完就關（子行程先結束時的 EPIPE 吞掉）。
// stdout／stderr 一律 setEncoding('utf8')：多位元組字（中文）落在兩個 chunk 交界時不切壞成 U+FFFD（#126）。
// 各 runner 不同的地方全是參數（各自維持改動前的行為，不統一）：見 docs/AI/agents-runner.md「子行程骨架」。
import { spawnTracked, killTree, abortedError } from '../cliquery.js';

/** 指令是 .js／.cjs／.mjs（測試的假 CLI、直接指到 npm 套件的入口）→ 要用目前的 node 執行。 */
export const isNodeScript = (bin) => /\.(c|m)?js$/i.test(bin);

/**
 * 跑一次子行程，回 onClose 的回傳值（它 throw＝reject）。
 * @param {{ cmd: string, args: string[], cwd: string, stdin?: string, signal?: AbortSignal, timeoutMs: number,
 *   timeoutError: () => Error, spawnOpts?: object, stderrLimit?: number,
 *   onLine?: (line: string) => void,
 *   onSpawnThrow?: (e: any) => any, onSpawnError?: (e: any) => any,
 *   onClose: (code: number|null, out: string, err: string) => any }} o
 *   - onLine：stdout 逐行（trim 過、空行略過；close 時先送殘留的最後一行）；沒給就整段收進 out
 *   - stderrLimit：stderr 只留前這麼多字（預設不限）
 *   - onSpawnThrow／onSpawnError：spawn 同步拋錯／'error' 事件 → 要 reject 的錯誤（預設原樣）
 * @returns {Promise<any>}
 */
export function runChild({ cmd, args, cwd, stdin, signal, timeoutMs, timeoutError, spawnOpts, stderrLimit = Infinity,
  onLine, onSpawnThrow = (e) => e, onSpawnError = (e) => e, onClose }) {
  return new Promise((resolve, reject) => {
    let child;
    try { child = spawnTracked(cmd, args, { cwd, ...spawnOpts }); } catch (e) { return reject(onSpawnThrow(e)); }
    let out = '', buf = '', err = '', done = false;
    const finish = (fn, v) => { if (done) return; done = true; clearTimeout(timer); signal?.removeEventListener('abort', onAbort); fn(v); };
    const stop = () => { killTree(child); for (const s of [child.stdout, child.stderr]) { try { s.destroy(); } catch { /* */ } } };
    const onAbort = () => { stop(); finish(reject, abortedError()); };
    const timer = setTimeout(() => { stop(); finish(reject, timeoutError()); }, timeoutMs);
    if (signal) { if (signal.aborted) return onAbort(); signal.addEventListener('abort', onAbort); }
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      if (!onLine) { out += d; return; }
      buf += d; let i;
      while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l && !done) onLine(l); }
    });
    // 一個 chunk 可能一次帶很多（Windows 管線常把連續寫入併成一塊），收到就截在上限
    child.stderr.on('data', (d) => { if (err.length < stderrLimit) err = (err + d).slice(0, stderrLimit); });
    child.on('error', (e) => finish(reject, onSpawnError(e)));
    child.on('close', (code) => {
      if (done) return;
      try {
        if (onLine && buf.trim()) onLine(buf.trim());
        finish(resolve, onClose(code, out, err));
      } catch (e) { finish(reject, e); }
    });
    child.stdin.on('error', () => {}); // 子行程先結束時寫 stdin 會 EPIPE
    child.stdin.end(stdin);
  });
}
